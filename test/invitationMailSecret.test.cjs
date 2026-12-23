const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readInvitationMailSecret, createSmtpMailer } = require('../services/invitationMailSecret.cjs');

const smtp = {
    transport: 'smtp', from: 'invites@example.invalid', host: 'smtp.example.invalid',
    port: 587, username: 'fixture-user', password: 'fixture-password',
};

test('reads the current SMTP secret and enforces TLS and the configured sender', async () => {
    let config = smtp;
    const transports = [];
    const messages = [];
    const mailer = createSmtpMailer({
        readSecret: async () => JSON.stringify(config),
        createTransport(options) {
            transports.push(options);
            return { async sendMail(message) {
                messages.push(message);
                return { messageId: 'synthetic-message', accepted: [message.to] };
            } };
        },
    });
    const request = { from: 'override@example.invalid', to: 'analyst@example.invalid', subject: 'Invitation' };
    await mailer.sendMail(request);
    config = { ...smtp, port: 465, password: 'rotated-fixture-password' };
    assert.deepEqual(await mailer.sendMail(request), { messageId: 'synthetic-message' });
    assert.deepEqual(transports.map(({ secure, requireTLS, auth }) => [secure, requireTLS, auth.pass]), [
        [false, true, smtp.password], [true, false, config.password],
    ]);
    assert.deepEqual(messages.map(message => message.from), [smtp.from, smtp.from]);
});

test('accepts approved SES sender settings and rejects unusable secrets', async () => {
    const ses = { transport: 'ses', from: 'invites@example.invalid' };
    assert.deepEqual(await readInvitationMailSecret(async () => JSON.stringify(ses)), ses);
    for (const config of [null, { ...smtp, password: '' }, { ...smtp, port: 25 }, { ...smtp, from: 'invalid\r\nfrom' }]) {
        await assert.rejects(readInvitationMailSecret(async () => JSON.stringify(config)),
            { message: 'Invitation mail configuration is unavailable.' });
    }
});

test('rejects a failed SMTP send without exposing transport details', async () => {
    const mailer = createSmtpMailer({
        readSecret: async () => JSON.stringify(smtp),
        createTransport: () => ({
            async sendMail() { throw new Error(smtp.password); },
        }),
    });
    await assert.rejects(mailer.sendMail({ to: 'analyst@example.invalid' }),
        { message: 'Invitation email could not be sent.' });
});
