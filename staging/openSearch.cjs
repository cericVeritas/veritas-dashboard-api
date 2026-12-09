function createOpenSearchRequest({ endpoint, getCredentials, fetcher = fetch }) {
    const origin = new URL(endpoint);
    if (origin.protocol !== 'https:' || origin.username || origin.password) {
        throw new Error('Invalid staging pricing endpoint');
    }

    return async (path, body, contentType = 'application/json') => {
        const url = new URL(path, origin);
        if (url.origin !== origin.origin) throw new Error('Invalid pricing search path');

        const { username, password } = await getCredentials();
        const authorization = 'Basic ' + Buffer.from(username + ':' + password).toString('base64');
        const response = await fetcher(url, {
            method: 'POST',
            redirect: 'error',
            headers: { authorization, 'content-type': contentType },
            body,
            signal: AbortSignal.timeout(7000),
        });
        if (!response.ok) throw new Error('Pricing search unavailable');
        return response.json();
    };
}

function amountCents(amount) {
    if (typeof amount !== 'number' || !Number.isFinite(amount) || amount < 0) return null;

    const cents = Math.round((amount + amount * Number.EPSILON) * 100);
    return Number.isSafeInteger(cents) ? cents : null;
}

module.exports = { amountCents, createOpenSearchRequest };
