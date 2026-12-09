const { DynamoDBClient, PutItemCommand, QueryCommand } = require('@aws-sdk/client-dynamodb');
const { createContractRegistry } = require('./contractRegistry.cjs');

function fromItem(item) {
  return Object.fromEntries(Object.entries(item).map(([name, value]) => [
    name, value.N === undefined ? value.S : Number(value.N),
  ]));
}

function dynamoContracts(tableName) {
  const dynamo = new DynamoDBClient();
  return createContractRegistry({
    async query(clientId, cursor) {
      const page = await dynamo.send(new QueryCommand({
        TableName: tableName,
        KeyConditionExpression: 'clientId = :client',
        ExpressionAttributeValues: { ':client': { S: clientId } },
        ExclusiveStartKey: cursor,
        ConsistentRead: true,
      }), { abortSignal: AbortSignal.timeout(5000) });
      return { records: (page.Items ?? []).map(fromItem), cursor: page.LastEvaluatedKey };
    },
    async put(record) {
      const item = Object.fromEntries(Object.entries(record).map(([name, value]) => [
        name, typeof value === 'number' ? { N: String(value) } : { S: value },
      ]));
      try {
        await dynamo.send(new PutItemCommand({
          TableName: tableName,
          Item: item,
          ConditionExpression: 'attribute_not_exists(contractId)',
          ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
        }), { abortSignal: AbortSignal.timeout(5000) });
      } catch (error) {
        if (error.name !== 'ConditionalCheckFailedException' || !error.Item) throw error;
        return fromItem(error.Item);
      }
      return null;
    },
  });
}

module.exports = { dynamoContracts };
