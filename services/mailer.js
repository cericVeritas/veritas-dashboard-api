import nodemailer from "nodemailer";
import { SecretsManagerClient, GetSecretValueCommand } from "@aws-sdk/client-secrets-manager";
const { createSmtpMailer } = require("./invitationMailSecret.cjs");

const secrets = new SecretsManagerClient();

export default createSmtpMailer({
    createTransport: options => nodemailer.createTransport(options),
    async readSecret() {
        const secretArn = process.env.INVITATION_MAIL_SECRET_ARN;
        if (!secretArn) throw new Error("Invitation mail requires a Secrets Manager secret.");
        const result = await secrets.send(new GetSecretValueCommand({ SecretId: secretArn }),
            { abortSignal: AbortSignal.timeout(4000) });
        return result.SecretString;
    },
});
