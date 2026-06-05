# Testing — Transactionify

All tests in this repository are unit tests that exercise Python source code in isolation. The philosophy is: test the contract of each layer, mock the layer below it, and never reach a real AWS service. Handler tests mock the service function they call. Service tests mock the DynamoDB tool functions they call. This keeps tests fast, deterministic, and free of network dependencies.

## Test location and structure

**Root test directory**

```
test/unit/src/python/
```

**Mirroring source structure**

Test files mirror the `src/python/` directory tree exactly. For every source module `src/python/transactionify/<path>/main.py` the corresponding test file is `test/unit/src/python/<path>/test_main.py`. For every service module `src/python/transactionify/services/<name>.py` the test file is `test/unit/src/python/services/test_<name>.py`.

Examples:
- `src/python/transactionify/handlers/api/rest/account/create/main.py` → `test/unit/src/python/handlers/api/rest/account/create/test_main.py`
- `src/python/transactionify/services/account.py` → `test/unit/src/python/services/test_account.py`
- `src/python/transactionify/handlers/authorizer/main.py` → `test/unit/src/python/handlers/test_authorizer.py`

Every directory in the test tree contains an `__init__.py`.

**pytest.ini location**

`test/unit/src/python/pytest.ini` — this is the working directory from which tests must be run.

**Running tests**

```bash
cd test/unit/src/python
pytest
```

The `pythonpath` in `pytest.ini` is set to `../../../../` (the repository root), which makes `src.python.transactionify.*` importable. Tests import source modules using the full dotted path from the repository root, e.g.:

```python
from src.python.transactionify.handlers.api.rest.account.create.main import handler
from src.python.transactionify.services.account import create_account
```

## Moto setup

Moto is available for tests that exercise the DynamoDB tool layer directly. Handler tests and service tests do not use moto — they mock at the function boundary instead (see Coverage expectations).

**Required decorator**

```python
from moto import mock_aws

@mock_aws
def test_something():
    ...
```

Use `@mock_aws` (moto v4+). Do not use the deprecated `@mock_dynamodb` decorator.

**Environment variables before imports**

The DynamoDB tool module reads `TABLE_NAME` at import time:

```python
TABLE_NAME = os.environ.get('TABLE_NAME')
table = dynamodb.Table(TABLE_NAME) if TABLE_NAME else None
```

When writing tests that exercise the tool layer directly, set `TABLE_NAME` before importing the module under test, or patch it via `unittest.mock.patch.dict(os.environ, {"TABLE_NAME": "test-table"})` in a fixture.

**DynamoDB table fixture**

When a test needs a real (mocked) DynamoDB table, create it with the exact schema the production table uses:

```python
import boto3

def create_test_table(table_name: str):
    dynamodb = boto3.resource('dynamodb', region_name='us-east-1')
    table = dynamodb.create_table(
        TableName=table_name,
        KeySchema=[
            {'AttributeName': 'PK', 'KeyType': 'HASH'},
            {'AttributeName': 'SK', 'KeyType': 'RANGE'},
        ],
        AttributeDefinitions=[
            {'AttributeName': 'PK', 'AttributeType': 'S'},
            {'AttributeName': 'SK', 'AttributeType': 'S'},
        ],
        BillingMode='PAY_PER_REQUEST',
    )
    table.wait_until_exists()
    return table
```

`PK` is HASH (String), `SK` is RANGE (String), billing mode is `PAY_PER_REQUEST`. No provisioned throughput values. Do not add GSIs or LSIs that do not exist in the production table defined in `lib/transactionify-stack.ts`.

## Coverage expectations

**Every handler test must cover**

1. Happy path — valid event with a well-formed authorizer context returns 200 with the expected response body shape.
2. Missing `user_id` in authorizer context — returns 401 with `{ "message": "Unauthorized" }`.
3. Missing `requestContext` / `authorizer` key entirely — returns 401.
4. Invalid or missing required body fields — returns 400 with a message that does not contain internal error details.
5. Invalid JSON body — returns 400.
6. Service raises `ValueError` — returns 400 with a safe message; the raw `ValueError` text must not appear in the response body.
7. Service raises an unexpected `Exception` — returns 500 with a generic safe message; internal error details must not appear in the response body.

Handler tests mock the service function at its import site within the handler module, e.g.:

```python
@patch('src.python.transactionify.handlers.api.rest.account.create.main.create_account')
def test_handler_success(self, mock_create_account):
    ...
```

**Every service test must cover**

1. Successful execution — verify the exact `pk`, `sk`, and `attributes` dict passed to each DynamoDB tool call using `mock_put_item.call_args_list[n]`.
2. All validation branches that raise `ValueError` — assert the exception message contains the expected keywords (e.g. `"Invalid currency"`, `"USD, EUR, GBP"`).
3. Return value shape — assert every key in the returned dict is present and has the correct value.
4. Side-effect count — assert `mock_put_item.call_count` equals the number of writes the service is expected to perform.

Service tests mock the tool functions at their import site within the service module, e.g.:

```python
@patch('src.python.transactionify.services.account.put_item')
@patch('src.python.transactionify.services.account.get_ttl_2_weeks')
@patch('src.python.transactionify.services.account.generate_uuidv7')
def test_create_account_usd(self, mock_uuid, mock_ttl, mock_put):
    ...
```

**What constitutes a complete test**

A test is complete when it:
- Asserts the HTTP status code (for handler tests).
- Asserts the full response body or the specific keys the API contract defines.
- Verifies the mock was called with the exact arguments expected — not just that it was called.
- Does not assert on implementation details invisible to the caller (e.g. internal variable names, unrelated log statements).

## What not to test

- **DynamoDB internals** — do not assert that `boto3` serialises a string attribute correctly, or that DynamoDB rejects a missing primary key. These are AWS SDK behaviours outside the service's responsibility.
- **AWS SDK behaviour** — do not test that `table.put_item` raises `ClientError` on throttle. If the service does not handle a specific AWS exception, there is no service behaviour to assert on.
- **The Lambda runtime itself** — do not test that Lambda passes `event` and `context` to the handler. Tests invoke `handler(event, None)` directly; that is sufficient.
- **moto fidelity** — do not write tests that rely on moto behaving identically to real DynamoDB for edge cases. Test service and tool behaviour through their public interfaces, not through moto internals.
- **`generate_uuidv7` output format** — the UUID generator is tested in `test/unit/src/python/tools/generators/test_uuid.py`. Service tests mock it and verify the returned value flows through correctly; they do not re-test the generator's output format.
