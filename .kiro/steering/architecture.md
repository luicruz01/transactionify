# Architecture — Transactionify

Transactionify is a serverless transaction-processing API built on AWS Lambda and API Gateway v2 (HTTP API). Each REST endpoint is a discrete Lambda function with a dedicated handler module; there is no shared runtime process. The service stores all state in a single DynamoDB table using the single-table design pattern. Infrastructure is defined in CDK (`lib/transactionify-stack.ts`) and all Lambda functions are deployed via the `LambdaServiceConstruct` from `@luicruz01/devex-framework`. The service boundary ends at the DynamoDB table; it has no outbound HTTP calls and no other data stores.

## Handler pattern

**File path convention**

Every API REST handler lives at:

```
src/python/transactionify/handlers/api/rest/<resource>/<verb>/main.py
```

Current handlers:
- `handlers/api/rest/account/create/main.py`
- `handlers/api/rest/payment/create/main.py`
- `handlers/api/rest/balance/get/main.py`
- `handlers/api/rest/transaction/list/main.py`

Non-API handlers (authorizer, provisioning) live directly under `handlers/`:
- `handlers/authorizer/main.py`
- `handlers/provisioning/main.py`

The CDK `handlerPath` is the dotted Python module path to the entry function, e.g. `transactionify.handlers.api.rest.account.create.main.handler`.

**What a handler must do**

1. Extract `user_id` from `event["requestContext"]["authorizer"]["lambda"]["user_id"]`. If this key path is absent or raises `KeyError` / `TypeError`, return `unauthorized("Unauthorized", "AuthorizationError")` immediately.
2. Parse and validate the request body or path parameters.
3. Call exactly one service function with validated inputs.
4. Return an HTTP response using a helper from `transactionify.tools.response` (`ok`, `bad_request`, `unauthorized`, `not_found`, `internal_server_error`).

**What a handler must not do**

- Import or call `boto3` directly.
- Call DynamoDB tool functions directly — all persistence goes through a service.
- Return raw exception messages or stack traces in the HTTP response body.
- Log `user_id`, account IDs, or monetary amounts at INFO level in production paths.

**Call chain**

```
handler(event, context)
  └─ service function  (e.g. create_account, create_payment)
       └─ tool function  (e.g. put_item, get_by_full_match, query_by_pk)
            └─ DynamoDB table via boto3
```

No layer may skip a level. Handlers do not call tools. Services do not call other services.

## Service pattern

**Location**

All service modules live under `src/python/transactionify/services/`:
- `account.py` — account creation and retrieval
- `payment.py` — payment creation
- `balance.py` — balance retrieval
- `transaction.py` — transaction listing
- `api_key.py` — API key registration and lookup

**Responsibilities**

Services own all business logic: domain validation, construction of DynamoDB key expressions, generation of UUIDv7 identifiers via `generate_uuidv7()`, TTL calculation via `get_ttl_2_weeks()`, and composition of the return dict. Services raise `ValueError` for domain validation failures (e.g. invalid currency, account not found, currency mismatch). Unhandled exceptions from the DynamoDB layer propagate to the handler unchanged.

**Interaction with tools**

Services import specific functions from `transactionify.tools.aws.dynamodb` and `transactionify.tools.generators.uuid`:

```python
from transactionify.tools.aws.dynamodb import put_item, get_by_full_match, get_ttl_2_weeks
from transactionify.tools.generators.uuid import generate_uuidv7
```

Services never instantiate a `boto3` resource or client directly.

## DynamoDB access pattern

**Single table design**

The table has exactly two key attributes: `PK` (HASH, String) and `SK` (RANGE, String). All item types share this one table. The billing mode is `PAY_PER_REQUEST`. The TTL attribute name is `ttl` (Unix timestamp, integer).

**Key prefixes in use**

| Item type | PK | SK |
|---|---|---|
| API key | `API_KEY#<api_key>` | `METADATA` |
| Account (owned by user) | `USER_ID#<user_id>` | `ACCOUNT#<account_id>` |
| Balance (owned by account) | `ACCOUNT#<account_id>` | `BALANCE` |
| Transaction | `ACCOUNT#<account_id>` | `TRANSACTION#<transaction_id>` |

All IDs are UUIDv7 strings.

**Query rules**

- Use `get_by_full_match(pk, sk)` for exact key lookups.
- Use `query_by_pk(pk, sk_prefix, limit)` for prefix-filtered queries.
- Use `query_by_pk_paginated(pk, sk_prefix, limit, exclusive_start_key)` when the caller needs cursor-based pagination. Default page size is 20; maximum is 100. Paginated results are sorted descending by SK (`ScanIndexForward=False`).
- Never use `table.scan()`. There is no scan operation in any service or tool.
- Pagination cursors are base64-encoded `LastEvaluatedKey` dicts. Use `encode_cursor` / `decode_cursor` from `transactionify.tools.aws.dynamodb`.

**TABLE_NAME**

The table name is always read from the `TABLE_NAME` environment variable:

```python
TABLE_NAME = os.environ.get('TABLE_NAME')
table = dynamodb.Table(TABLE_NAME) if TABLE_NAME else None
```

All DynamoDB tool functions raise `ValueError("TABLE_NAME environment variable not set")` when `table` is `None`. Never hardcode a table name anywhere in `src/`.

## API Gateway integration

**Route-to-Lambda mapping**

Each route maps to exactly one Lambda function. Current routes as defined in `lib/transactionify-stack.ts`:

| Method | Path | Lambda construct |
|---|---|---|
| `POST` | `/api/v1/accounts` | `CreateAccountLambda` |
| `POST` | `/api/v1/accounts/{account_id}/payments` | `CreatePaymentLambda` |
| `GET` | `/api/v1/accounts/{account_id}/balance` | `GetBalanceLambda` |
| `GET` | `/api/v1/accounts/{account_id}/transactions` | `ListTransactionsLambda` |

**Authorizer context**

Every route is protected by the `HttpLambdaAuthorizer` backed by `AuthorizerLambda`. The authorizer uses **response format 2.0** (simple response). On success it returns:

```json
{
  "isAuthorized": true,
  "context": {
    "user_id": "<uuidv7>"
  }
}
```

API Gateway injects that context into each downstream event as:

```json
{
  "requestContext": {
    "authorizer": {
      "lambda": {
        "user_id": "<uuidv7>"
      }
    }
  }
}
```

**How handlers read user_id**

```python
user_id = event['requestContext']['authorizer']['lambda']['user_id']
```

This is the only approved path for reading identity. Never derive identity from the request body, query string, path parameters, or any header.

**Authorization header format**

Clients send `Authorization: APIKey <uuidv7>`. The scheme must be `APIKey` (case-insensitive). Bearer tokens are not supported and return `isAuthorized: false`.

## CDK infrastructure

**LambdaServiceConstruct**

All Lambda functions use `LambdaServiceConstruct` from `@luicruz01/devex-framework`:

```typescript
import { LambdaServiceConstruct } from '@luicruz01/devex-framework';

new LambdaServiceConstruct(this, '<ConstructId>', {
  handlerPath: 'transactionify.handlers.<module>.handler',
  codePath: 'src/python',
  table: table,
  workId: 'FIN-<number>',
});
```

Never use `new lambda.Function()` directly anywhere in `lib/`.

**workId**

`workId` must be set on every `LambdaServiceConstruct`. The valid pattern is `^FIN-\d+$` as defined in `.devex/config.yaml`. A construct without `workId` must not be merged.

**Table permissions**

Grant the minimum required permissions after constructing each Lambda:

| Access needed | Method |
|---|---|
| Read only | `table.grantReadData(construct.function)` |
| Write only | `table.grantWriteData(construct.function)` |
| Read and write | `table.grantReadWriteData(construct.function)` |

The table name is passed to each Lambda automatically by `LambdaServiceConstruct` as the `TABLE_NAME` environment variable.
