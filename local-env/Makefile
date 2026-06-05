.PHONY: up down test test-local logs clean

up:
	docker-compose up -d
	@echo "DynamoDB local running on port 8000"

down:
	docker-compose down

test:
	cd test/unit/src/python && uv run pytest -v

test-local:
	AWS_ACCESS_KEY_ID=local \
	AWS_SECRET_ACCESS_KEY=local \
	AWS_DEFAULT_REGION=us-east-1 \
	DYNAMODB_ENDPOINT=http://localhost:8000 \
	TABLE_NAME=TransactionifyTable \
	cd test/unit/src/python && uv run pytest -v

logs:
	docker-compose logs -f dynamodb-local

clean:
	docker-compose down -v
	find . -type d -name __pycache__ -exec rm -rf {} +
	find . -type d -name .pytest_cache -exec rm -rf {} +
