const { GetItemCommand, QueryCommand, DynamoDBClient } = require('@aws-sdk/client-dynamodb');
const { GetObjectCommand, HeadObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } = require('@aws-sdk/client-s3');
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');

function claimsStorage(bucket, table) {
  const s3 = new S3Client();
  const db = new DynamoDBClient();
  const s3Send = command => s3.send(command, { abortSignal: AbortSignal.timeout(15000) });
  const dbSend = command => db.send(command, { abortSignal: AbortSignal.timeout(5000) });
  const transactionKey = (id, ordinal) => ({ submissionId: { S: id }, claimOrdinal: { N: String(ordinal) } });
  const claimFields = 'claimOrdinal, claimReference, serviceType';

  async function published(key) {
    const result = await s3Send(new ListObjectsV2Command({ Bucket: bucket, Prefix: key, MaxKeys: 1 }));
    return result.Contents?.[0]?.Key === key;
  }
  async function read(key) {
    const value = await s3Send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    return JSON.parse(await value.Body.transformToString());
  }
  return {
    async stage(key, bytes, fileHash, contentType = 'application/edi-x12') {
      try {
        const result = await s3Send(new PutObjectCommand({
          Bucket: bucket, Key: key, Body: bytes, ContentType: contentType,
          IfNoneMatch: '*', Metadata: { sha256: fileHash },
        }));
        return result.VersionId;
      } catch (error) {
        if (error.$metadata?.httpStatusCode !== 412) throw error;
        const existing = await s3Send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
        return existing.Metadata?.sha256 === fileHash ? existing.VersionId : false;
      }
    },
    async summary(id) {
      const result = await dbSend(new GetItemCommand({
        TableName: table, ConsistentRead: true, Key: transactionKey(id, -1),
        ProjectionExpression: 'clientId, workflowStatus, filename',
      }));
      return result.Item;
    },
    async claim(id, ordinal) {
      const result = await dbSend(new GetItemCommand({
        TableName: table, ConsistentRead: true, Key: transactionKey(id, ordinal), ProjectionExpression: claimFields,
      }));
      return result.Item;
    },
    async claims(id, after) {
      const page = await dbSend(new QueryCommand({
        TableName: table, ConsistentRead: true, Limit: 25,
        KeyConditionExpression: 'submissionId = :id AND claimOrdinal > :after',
        ExpressionAttributeValues: { ':id': { S: id }, ':after': { N: String(after ?? -1) } },
        ProjectionExpression: claimFields,
      }));
      return { records: page.Items, nextCursor: page.LastEvaluatedKey?.claimOrdinal.N ?? null };
    },
    job: id => read('work/' + id + '/submission.json'),
    async plan(id) {
      const key = 'work/' + id + '/results.json';
      return await published(key) ? read(key) : null;
    },
    published,
    download: (key, name) => getSignedUrl(s3, new GetObjectCommand({
      Bucket: bucket, Key: key,
      ResponseContentDisposition: name ? `attachment; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, char => '%' + char.charCodeAt(0).toString(16))}`
        : 'attachment; filename="' + key.split('/').pop() + '"',
      ResponseCacheControl: 'private, no-store',
    }), { expiresIn: 120 }),
  };
}

module.exports = { claimsStorage };
