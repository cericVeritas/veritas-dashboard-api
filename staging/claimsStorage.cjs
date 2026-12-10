const { GetItemCommand, DynamoDBClient } = require('@aws-sdk/client-dynamodb');
const { GetObjectCommand, HeadObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } = require('@aws-sdk/client-s3');
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');

function claimsStorage(bucket, table) {
  const s3 = new S3Client();
  const db = new DynamoDBClient();
  const s3Send = command => s3.send(command, { abortSignal: AbortSignal.timeout(15000) });

  async function published(key) {
    const result = await s3Send(new ListObjectsV2Command({ Bucket: bucket, Prefix: key, MaxKeys: 1 }));
    return result.Contents?.[0]?.Key === key;
  }
  async function read(key) {
    const value = await s3Send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    return JSON.parse(await value.Body.transformToString());
  }
  return {
    async stage(key, bytes, fileHash) {
      try {
        const result = await s3Send(new PutObjectCommand({
          Bucket: bucket, Key: key, Body: bytes, ContentType: 'application/edi-x12',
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
      const result = await db.send(new GetItemCommand({
        TableName: table, ConsistentRead: true,
        Key: { submissionId: { S: id }, claimOrdinal: { N: '-1' } },
        ProjectionExpression: 'clientId, workflowStatus',
      }), { abortSignal: AbortSignal.timeout(5000) });
      return result.Item;
    },
    job: id => read('work/' + id + '/submission.json'),
    async plan(id) {
      const key = 'work/' + id + '/results.json';
      return await published(key) ? read(key) : null;
    },
    published,
    download: key => getSignedUrl(s3, new GetObjectCommand({
      Bucket: bucket, Key: key,
      ResponseContentDisposition: 'attachment; filename="' + key.split('/').pop() + '"',
      ResponseCacheControl: 'private, no-store',
    }), { expiresIn: 120 }),
  };
}

module.exports = { claimsStorage };
