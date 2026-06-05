# Security — Transactionify

Transactionify's security boundary is enforced at the API Gateway layer by a Lambda authorizer that validates every inbound request before any handler code runs. Identity is established once by the authorizer, injected into the event context, and treated as trusted by all downstream handlers. No handler performs its own authentication. All secrets and configuration values are passed as Lambda environment variables; nothing is hardcoded in source. CI/CD authenticates to AWS via OIDC — no long-lived credentials are stored in the repository.

## Authorization model

**Lambda authorizer**

The authorizer (`handlers/authorizer/main.py`) validates the `Authorization` header on every request. The expected format is `APIKey <uuidv7>` (scheme is case-insensitive). The API key is a UUIDv7 string that must pass both format validation (`is_valid_uuidv7`) and a DynamoDB lookup before the request is forwarded.

On failure the authorizer returns `{ "isAuthorized": false }` with no body — it never returns an error message that could enumerate valid keys or describe the failure reason to the caller.

**user_id injection**

When the authorizer approves a request it places the resolved `user_id` in the authorizer context:

```json
{ "isAuthorized": true, "context": { "user_id": "<uuidv7>" } }
```

API Gateway injects this into the downstream event. The only approved way to read it in a handler is:

```python
user_id = event['requestContext']['authorizer']['lambda']['user_id']
```

**Identity must never come from user input**

Handlers must never read `user_id` from the request body, query string, path parameters, or any header. If the key path above is missing or raises `KeyError` / `TypeError`, the handler must return `unauthorized("Unauthorized", "AuthorizationError")` immediately and stop processing.

**Account ownership enforcement**

Services enforce ownership by constructing the account lookup key as `USER_ID#<user_id> / ACCOUNT#<account_id>`. A request for an account that does not belong to the authenticated user returns no item from DynamoDB and the service raises `ValueError("Account not found or does not belong to user")`. The handler maps this to a 400 or 404 response — never to a 403 that would confirm the account exists for a different user.

## Error handling rules

**What must never appear in HTTP responses**

- Raw exception messages (`str(e)`) from any `except Exception` block.
- Stack traces or Python module paths.
- DynamoDB error codes, table names, or ARNs.
- Internal host names, connection strings, or infrastructure details.
- The actual `user_id`, account IDs, or API key values echoed back in error bodies.

**Correct error response format**

All error responses use helpers from `transactionify.tools.response`. The body is always a JSON object with a single `message` key:

```json
{ "message": "<human-readable safe string>" }
```

Example pattern for a handler's `except Exception` block:

```python
except Exception as e:
    print(f"Failed to create account: {str(e)}")          # internal log only
    return internal_server_error(
        'An error occurred while creating the account',   # safe client message
        'InternalError'
    )
```

Log the real error with `print()` for CloudWatch. Return a generic message to the client. These two strings must never be identical.

**Validation errors from services**

Services raise `ValueError` for domain validation failures. Handlers catch `ValueError` and return a `bad_request` response with a safe, non-internal message. The message must not reproduce the raw `ValueError` text unless that text was already written as a safe, user-facing string (e.g. `"Invalid currency. Allowed values: USD, EUR, GBP"`).

## PII and sensitive data

**Sensitive fields in this service**

| Field | Sensitivity |
|---|---|
| `user_id` | Identifies a user — do not log at INFO level in steady-state paths |
| API key value | Secret credential — never log the full value |
| `amount.value` | Financial amount — do not log in handler-level print statements |
| `currency` | Low sensitivity, safe to log |
| `account_id` | Resource identifier — avoid bulk logging |

**Logging rules**

- Never log the raw API key string. The authorizer logs `"API key validated successfully for user: <user_id>"` — this pattern is the maximum acceptable detail for key validation events.
- On authorization failure log only `"No API key provided"` or `"Invalid UUIDv7 format"` — never log the submitted value.
- Full-event logging (`json.dumps(event)`) exposes the request body (amounts, currency) to CloudWatch on every invocation. Remove or scope this to debug builds only in production handlers.

**DynamoDB storage rules**

- Monetary `value` fields are stored as strings (e.g. `"100.00"`) to avoid floating-point representation issues. Never store amounts as numbers.
- No PII beyond `user_id` is stored in the table. There are no name, email, or address fields.
- All non-API-key records carry a `ttl` attribute set by `get_ttl_2_weeks()` (two weeks from creation, Unix timestamp integer). API key records (`API_KEY#<key> / METADATA`) have no TTL and do not expire.

## Secrets management

**Environment variables only**

The only approved mechanism for secrets and configuration values is Lambda environment variables. `TABLE_NAME` is the only configuration value currently required at runtime. `LambdaServiceConstruct` injects it automatically — no handler sets it manually.

**What must never be hardcoded**

- DynamoDB table names — always read via `os.environ.get('TABLE_NAME')`.
- AWS account IDs, region strings, or resource ARNs anywhere in `src/python/`.
- API keys, passwords, or signing secrets anywhere in the repository.
- AWS access key ID or secret access key — Lambda execution roles provide credentials via the instance metadata service.

**CI/CD authentication**

The GitHub Actions pipelines in `.github/workflows/` authenticate to AWS via OIDC. No `AWS_ACCESS_KEY_ID` or `AWS_SECRET_ACCESS_KEY` values are stored as GitHub secrets or committed to the repository. Any PR that adds hardcoded credentials must be rejected immediately and the credential rotated before the branch is closed.
