import { createServer } from 'node:http';

const HOST = '127.0.0.1';

const PORT = 8444;

const server = createServer((request, response) => {
    console.log(
        `${request.method} ${request.url}`
    );

    response.writeHead(402, {
        'Content-Type': 'application/json',

        // Deliberately malformed payment requirements.
        'PAYMENT-REQUIRED': 'invalid-payment-requirements'
    });

    response.end(
        JSON.stringify({
            error: 'Payment required'
        })
    );
});

server.listen(PORT, HOST, () => {
    console.log(
        `Broken x402 endpoint: http://${HOST}:${PORT}/paid`
    );
});

process.on('SIGINT', () => {
    server.close(() => {
        process.exit(0);
    });
});

process.on('SIGTERM', () => {
    server.close(() => {
        process.exit(0);
    });
});