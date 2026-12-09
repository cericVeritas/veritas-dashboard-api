const { DynamoDBClient, GetItemCommand, PutItemCommand, QueryCommand, UpdateItemCommand } = require('@aws-sdk/client-dynamodb');
const { createContractRegistry } = require('./contractRegistry.cjs');

function fromItem(item) {
  return Object.fromEntries(Object.entries(item).map(([name, value]) => [
    name, value.N === undefined ? value.S : Number(value.N),
  ]));
}

const attribute = value => typeof value === 'number' ? { N: String(value) } : { S: value };

function dynamoContracts(tableName) {
  const dynamo = new DynamoDBClient();
  const keyFor = (clientId, contractId) => ({ clientId: { S: clientId }, contractId: { S: contractId } });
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
    async get(clientId, contractId) {
      const response = await dynamo.send(new GetItemCommand({
        TableName: tableName, Key: keyFor(clientId, contractId), ConsistentRead: true,
      }), { abortSignal: AbortSignal.timeout(5000) });
      return response.Item && fromItem(response.Item);
    },
    async put(record) {
      const item = Object.fromEntries(Object.entries(record).map(([name, value]) => [name, attribute(value)]));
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
    async update(clientId, contractId, revision, changes) {
      const names = { '#revision': 'revision' };
      const values = { ':expected': attribute(revision) };
      const assignments = Object.entries(changes).map(([name, value]) => {
        names['#' + name] = name;
        values[':' + name] = attribute(value);
        return '#' + name + ' = :' + name;
      });
      const revisionCheck = revision === 0
        ? '(attribute_not_exists(#revision) OR #revision = :expected)'
        : '#revision = :expected';
      try {
        const response = await dynamo.send(new UpdateItemCommand({
          TableName: tableName,
          Key: keyFor(clientId, contractId),
          ConditionExpression: 'attribute_exists(contractId) AND ' + revisionCheck,
          UpdateExpression: 'SET ' + assignments.join(', '),
          ExpressionAttributeNames: names,
          ExpressionAttributeValues: values,
          ReturnValues: 'ALL_NEW',
          ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
        }), { abortSignal: AbortSignal.timeout(5000) });
        return { record: fromItem(response.Attributes) };
      } catch (error) {
        if (error.name !== 'ConditionalCheckFailedException') throw error;
        return { existing: Boolean(error.Item) };
      }
    },
  });
}

module.exports = { dynamoContracts };
