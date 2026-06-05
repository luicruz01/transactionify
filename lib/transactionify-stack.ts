#!/usr/bin/env node
import * as cdk from 'aws-cdk-lib';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as apigwv2 from 'aws-cdk-lib/aws-apigatewayv2';
import * as apigwv2_integrations from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import * as apigwv2_authorizers from 'aws-cdk-lib/aws-apigatewayv2-authorizers';
import { Construct } from 'constructs';
import { LambdaServiceConstruct } from '@luicruz01/devex-framework';

export class TransactionifyStack extends cdk.Stack {
    constructor(scope: Construct, id: string, props?: cdk.StackProps) {
        super(scope, id, props);

        // Apply tags to all resources in this stack
        cdk.Tags.of(this).add('finops:Project', 'Transactionify');
        cdk.Tags.of(this).add('finops:Service', 'Transactionify API');
        cdk.Tags.of(this).add('finops:Team', 'Platform');
        cdk.Tags.of(this).add('finops:Owner', 'ruy.garcia');
        cdk.Tags.of(this).add('project-type', 'api')
        cdk.Tags.of(this).add('infrastructure', 'cdk');

        // DynamoDB table for single table pattern
        const table = new dynamodb.Table(this, 'DynamoDBTable', {
            tableName: `${cdk.Stack.of(this).stackName}-table`,
            partitionKey: {
                name: 'PK',
                type: dynamodb.AttributeType.STRING,
            },
            sortKey: {
                name: 'SK',
                type: dynamodb.AttributeType.STRING,
            },
            billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
            removalPolicy: cdk.RemovalPolicy.DESTROY,
            timeToLiveAttribute: 'ttl',
        });

        // API Gateway v2 (HTTP API)
        const httpApi = new apigwv2.HttpApi(this, 'HttpApi', {
            apiName: `${cdk.Stack.of(this).stackName}-api`,
            createDefaultStage: true,
        });

        const authorizerConstruct = new LambdaServiceConstruct(this, 'AuthorizerLambda', {
            handlerPath: 'transactionify.handlers.authorizer.main.handler',
            codePath: 'src/python',
            table: table,
            workId: 'FIN-002',
        });
        const authorizerLambda = authorizerConstruct.function;

        // Grant read permissions to authorizer Lambda
        table.grantReadData(authorizerLambda);

        const authorizer = new apigwv2_authorizers.HttpLambdaAuthorizer('LambdaAuthorizer', authorizerLambda, {
            identitySource: ['$request.header.Authorization'],
            resultsCacheTtl: cdk.Duration.minutes(0),
            responseTypes: [apigwv2_authorizers.HttpLambdaResponseType.SIMPLE],
        });

        const provisioningConstruct = new LambdaServiceConstruct(this, 'ProvisioningLambda', {
            handlerPath: 'transactionify.handlers.provisioning.main.handler',
            codePath: 'src/python',
            table: table,
            workId: 'FIN-002',
        });
        const provisioningLambda = provisioningConstruct.function;

        // Grant write permissions to provisioning Lambda
        table.grantWriteData(provisioningLambda);

        // Lambda function for creating new Account
        const createAccountConstruct = new LambdaServiceConstruct(this, 'CreateAccountLambda', {
            handlerPath: 'transactionify.handlers.api.rest.account.create.main.handler',
            codePath: 'src/python',
            table: table,
            workId: 'FIN-002',
        });
        const createAccountLambda = createAccountConstruct.function;

        // Grant read/write permissions to create account Lambda
        table.grantReadWriteData(createAccountLambda);

        // Create new Account
        const createAccountIntegration = new apigwv2_integrations.HttpLambdaIntegration('CreateAccountIntegration', createAccountLambda);
        httpApi.addRoutes({
            path: '/api/v1/accounts',
            methods: [apigwv2.HttpMethod.POST],
            integration: createAccountIntegration,
            authorizer: authorizer,
        });

        // Lambda function for creating new Payment
        const createPaymentConstruct = new LambdaServiceConstruct(this, 'CreatePaymentLambda', {
            handlerPath: 'transactionify.handlers.api.rest.payment.create.main.handler',
            codePath: 'src/python',
            table: table,
            workId: 'FIN-002',
        });
        const createPaymentLambda = createPaymentConstruct.function;

        // Grant read/write permissions to create payment Lambda
        table.grantReadWriteData(createPaymentLambda);

        // Create new Payment
        const createPaymentIntegration = new apigwv2_integrations.HttpLambdaIntegration('CreatePaymentIntegration', createPaymentLambda);
        httpApi.addRoutes({
            path: '/api/v1/accounts/{account_id}/payments',
            methods: [apigwv2.HttpMethod.POST],
            integration: createPaymentIntegration,
            authorizer: authorizer,
        });

        // Lambda function for getting account balance
        const getBalanceConstruct = new LambdaServiceConstruct(this, 'GetBalanceLambda', {
            handlerPath: 'transactionify.handlers.api.rest.balance.get.main.handler',
            codePath: 'src/python',
            table: table,
            workId: 'FIN-002',
        });
        const getBalanceLambda = getBalanceConstruct.function;

        // Grant read permissions to get balance Lambda
        table.grantReadData(getBalanceLambda);

        // Get Balance
        const getBalanceIntegration = new apigwv2_integrations.HttpLambdaIntegration('GetBalanceIntegration', getBalanceLambda);
        httpApi.addRoutes({
            path: '/api/v1/accounts/{account_id}/balance',
            methods: [apigwv2.HttpMethod.GET],
            integration: getBalanceIntegration,
            authorizer: authorizer,
        });

        // Lambda function for listing account transactions
        const listTransactionsConstruct = new LambdaServiceConstruct(this, 'ListTransactionsLambda', {
            handlerPath: 'transactionify.handlers.api.rest.transaction.list.main.handler',
            codePath: 'src/python',
            table: table,
            workId: 'FIN-002',
        });
        const listTransactionsLambda = listTransactionsConstruct.function;

        // Grant read permissions to list transactions Lambda
        table.grantReadData(listTransactionsLambda);

        // List Transactions
        const listTransactionsIntegration = new apigwv2_integrations.HttpLambdaIntegration('ListTransactionsIntegration', listTransactionsLambda);
        httpApi.addRoutes({
            path: '/api/v1/accounts/{account_id}/transactions',
            methods: [apigwv2.HttpMethod.GET],
            integration: listTransactionsIntegration,
            authorizer: authorizer,
        });

        // Output the API Gateway URL
        new cdk.CfnOutput(this, 'ApiUrl', {
            value: httpApi.apiEndpoint,
            description: 'HTTP API Gateway endpoint URL',
            exportName: `${cdk.Stack.of(this).stackName}-api-url`,
        });

        // Output the DynamoDB table name
        new cdk.CfnOutput(this, 'TableName', {
            value: table.tableName,
            description: 'DynamoDB table name',
            exportName: `${cdk.Stack.of(this).stackName}-table-name`,
        });
    }
}
