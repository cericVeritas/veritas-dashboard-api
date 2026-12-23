const { ObjectId } = require('mongodb');
const { openMembershipConnection } = require('./mongoMembership.cjs');
const { pilotConnection, pilotProvisioningSlots, pilotProvisioningStaff, provisionerName } =
  require('./pilotMongoMembership.cjs');

const reply = (statusCode, body) => ({ statusCode, body });
const unavailable = () => reply(403, { error: 'Fiducia360 staff access is required.' });
const view = row => ({
  accountId: row._id.toString(), clientId: row.clientId, email: row.firstAdminEmail, name: row.name,
});

function pilotAccountProvisioner({ slots, staffId, loadConnection, connect = openMembershipConnection, now = Date.now }) {
  let connection;
  const database = () => {
    connection ??= loadConnection().then(connect).catch(error => { connection = undefined; throw error; });
    return connection;
  };
  return async ({ action, actorId, name, email, clientId } = {}) => {
    if (!staffId || actorId !== staffId) return unavailable();
    if (!['list', 'create'].includes(action)) return reply(405, { error: 'Method unavailable.' });
    const { db } = await database();
    const accounts = db.collection('accounts');
    if (action === 'list') {
      const rows = await accounts.find({
        _id: { $in: [...slots.keys()].map(id => new ObjectId(id)) }, active: true, createdBy: staffId,
      }).toArray();
      const owned = rows.filter(row => {
        const slot = slots.get(row._id.toString());
        return slot && slot.clientId === row.clientId && slot.email === row.firstAdminEmail;
      });
      return reply(200, { accounts: owned.map(view), availableClients: [...slots.values()]
        .map(slot => slot.clientId).filter(available => !owned.some(row => row.clientId === available)) });
    }

    const slot = [...slots.values()].find(entry => entry.clientId === clientId);
    const display = typeof name === 'string' ? name.trim() : '';
    if (!slot || email !== slot.email || !display || display.length > 160 || /[\u0000-\u001f\u007f]/.test(display)) {
      return reply(400, { error: 'Enter a customer name and the approved administrator inbox for this claims client.' });
    }
    const row = {
      _id: new ObjectId(slot.accountId), name: display, clientId, active: true,
      firstAdminEmail: email, createdBy: staffId, createdAt: now(),
    };
    try {
      await accounts.insertOne(row);
      return reply(201, { account: view(row) });
    } catch (error) {
      if (error.code !== 11000) throw error;
      const existing = await accounts.findOne({ _id: row._id });
      if (!existing || existing.active !== true || existing.createdBy !== staffId || existing.clientId !== clientId ||
          existing.firstAdminEmail !== email || existing.name !== display) {
        return reply(409, { error: 'This claims client has already been assigned to a customer.' });
      }
      return reply(200, { account: view(existing) });
    }
  };
}

let handler;
exports.handler = async event => {
  try {
    if (!handler) {
      const slots = pilotProvisioningSlots(process.env.PILOT_MONGO_PROVISIONING_SLOTS);
      const staffId = pilotProvisioningStaff(process.env.PILOT_MONGO_STAFF_ID, slots);
      handler = pilotAccountProvisioner({ slots, staffId, async loadConnection() {
        const arn = process.env.PILOT_MONGO_PROVISIONER_SECRET;
        if (!/^arn:aws:secretsmanager:us-east-1:[0-9]{12}:secret:fiducia360-pre-release-account-membership\/provisioner-[A-Za-z0-9]+$/.test(arn ?? '')) {
          throw new Error('The isolated account provisioner secret is required.');
        }
        const { GetSecretValueCommand, SecretsManagerClient } = require('@aws-sdk/client-secrets-manager');
        const response = await new SecretsManagerClient().send(new GetSecretValueCommand({ SecretId: arn }),
          { abortSignal: AbortSignal.timeout(4000) });
        return pilotConnection(JSON.parse(response.SecretString), process.env.PILOT_MONGO_ENDPOINT, provisionerName);
      } });
    }
    return await handler(event);
  } catch {
    console.error('Fiducia360 isolated account provisioning failed');
    throw new Error('Isolated account provisioning unavailable.');
  }
};
exports.pilotAccountProvisioner = pilotAccountProvisioner;
