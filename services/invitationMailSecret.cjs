const MAILBOX = /^[^\s@<>\x00-\x1f]+@[^\s@<>\x00-\x1f]+\.[^\s@<>\x00-\x1f]+$/;
const HOST = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i;
const nonempty = value => typeof value === 'string' && value.length > 0;

async function readInvitationMailSecret(readSecret) {
    try {
        const config = JSON.parse(await readSecret());
        if (typeof config.from === 'string' && MAILBOX.test(config.from)) {
            if (config.transport === 'ses') {
                return { transport: config.transport, from: config.from };
            }
            if (config.transport === 'smtp' && typeof config.host === 'string' && HOST.test(config.host) &&
                [465, 587].includes(config.port) && nonempty(config.username) && nonempty(config.password)) {
                return config;
            }
        }
    } catch {
        // Secret lookup and parsing errors can contain sensitive details.
    }
    throw new Error('Invitation mail configuration is unavailable.');
}

function createSmtpMailer({ readSecret, createTransport }) {
    return {
        async sendMail({ to, subject, text, html }) {
            const { transport, host, port, username, password, from } = await readInvitationMailSecret(readSecret);
            if (transport !== 'smtp') throw new Error('Invitation mail configuration is unavailable.');
            try {
                const mailer = createTransport({
                    host, port, secure: port === 465, requireTLS: port === 587,
                    auth: { user: username, pass: password },
                });
                const result = await mailer.sendMail({ from, to, subject, text, html });
                if (!result?.accepted?.length || result.rejected?.length) {
                    throw new Error('SMTP recipient was not accepted.');
                }
                return { messageId: result.messageId };
            } catch {
                throw new Error('Invitation email could not be sent.');
            }
        },
    };
}

module.exports = { readInvitationMailSecret, createSmtpMailer };
