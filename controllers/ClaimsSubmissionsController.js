import { InvokeCommand, LambdaClient } from '@aws-sdk/client-lambda';

import Properties from '../properties';
import OrganizationModel from '../models/OrganizationModel';
import { authorize } from '../security/SecurityManager';
import { createSubmissionsHandler } from '../services/claimsSubmissions.cjs';

export default {
    init(router) {
        const functionArn = process.env.CLAIMS_ENGINE_SUBMISSION_LIST_ARN;
        const organizationMap = process.env.CLAIMS_ENGINE_ORGANIZATION_CLIENTS;
        if (!functionArn || !organizationMap) return;

        const client = new LambdaClient({ region: functionArn.split(':')[3] });
        const organizationClients = new Map(Object.entries(JSON.parse(organizationMap))
            .map(([id, clientId]) => [id.toLowerCase(), clientId]));
        router.get(Properties.API + '/claims-engine/organizations/:organizationId/submissions',
            authorize(['USER']),
            createSubmissionsHandler({
                organizationClients,
                findMembership: (userId, organizationId) => OrganizationModel.findByUserAndId(userId, organizationId),
                invokeList: async input => {
                    const response = await client.send(new InvokeCommand({
                        FunctionName: functionArn,
                        Payload: Buffer.from(JSON.stringify(input)),
                    }), { abortSignal: AbortSignal.timeout(15000) });
                    if (response.FunctionError || !response.Payload) {
                        throw new Error('Submission list invocation failed');
                    }
                    return JSON.parse(Buffer.from(response.Payload).toString('utf8'));
                },
            }));
    },
};
