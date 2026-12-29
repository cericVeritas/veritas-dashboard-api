const { DynamoDBClient, GetItemCommand, QueryCommand, TransactWriteItemsCommand } = require('@aws-sdk/client-dynamodb');
const { createContractRegistry } = require('./contractRegistry.cjs');

function fromItem(item) {
  return Object.fromEntries(Object.entries(item).map(([name, value]) => [
    name, value.N === undefined ? value.S : Number(value.N),
  ]));
}

const attribute = value => typeof value === 'number' ? { N: String(value) } : { S: value };

function dynamoContracts(tableName, historyTable, options) {
  const dynamo = new DynamoDBClient(options);
  const keyFor = (clientId, contractId) => ({ clientId: { S: clientId }, contractId: { S: contractId } });
  const historyKey = (clientId, contractId) => ({ S: clientId + '#' + contractId });

  async function get(clientId, contractId) {
    const response = await dynamo.send(new GetItemCommand({
      TableName: tableName, Key: keyFor(clientId, contractId), ConsistentRead: true,
    }), { abortSignal: AbortSignal.timeout(5000) });
    return response.Item && fromItem(response.Item);
  }

  async function commit(registryWrite, clientId, contractId, event) {
    const historyWrite = {
      Put: {
        TableName: historyTable,
        Item: {
          contractKey: historyKey(clientId, contractId),
          revision: attribute(event.revision),
          event: { S: JSON.stringify(event) },
        },
        ConditionExpression: 'attribute_not_exists(contractKey)',
      },
    };
    try {
      await dynamo.send(new TransactWriteItemsCommand({
        TransactItems: [registryWrite, historyWrite],
      }), { abortSignal: AbortSignal.timeout(5000) });
      return true;
    } catch (error) {
      if (error.name === 'TransactionCanceledException' && error.CancellationReasons?.[0]?.Code === 'ConditionalCheckFailed') {
        return false;
      }
      throw error;
    }
  }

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
    get,
    async readHistory(clientId, contractId) {
      const events = [];
      let cursor;
      do {
        const page = await dynamo.send(new QueryCommand({
          TableName: historyTable,
          KeyConditionExpression: 'contractKey = :contract',
          ExpressionAttributeValues: { ':contract': historyKey(clientId, contractId) },
          ScanIndexForward: false,
          ExclusiveStartKey: cursor,
          ConsistentRead: true,
        }), { abortSignal: AbortSignal.timeout(5000) });
        events.push(...(page.Items ?? []).map(item => JSON.parse(item.event.S)));
        cursor = page.LastEvaluatedKey;
      } while (cursor);
      return events;
    },
    async put(record, event) {
      const item = Object.fromEntries(Object.entries(record).map(([name, value]) => [name, attribute(value)]));
      const saved = await commit({
        Put: {
          TableName: tableName,
          Item: item,
          ConditionExpression: 'attribute_not_exists(contractId)',
        },
      }, record.clientId, record.contractId, event);
      if (saved) return null;
      const existing = await get(record.clientId, record.contractId);
      if (!existing) throw new Error('Contract missing after a conflicting create');
      return existing;
    },
    async update(clientId, contractId, revision, changes, event) {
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
      return commit({
        Update: {
          TableName: tableName,
          Key: keyFor(clientId, contractId),
          ConditionExpression: 'attribute_exists(contractId) AND ' + revisionCheck,
          UpdateExpression: 'SET ' + assignments.join(', '),
          ExpressionAttributeNames: names,
          ExpressionAttributeValues: values,
        },
      }, clientId, contractId, event);
    },
  });
}

module.exports = { dynamoContracts };
