// Chạy TRƯỚC mọi file test (jest setupFiles): biến môi trường cố định cho test, không đọc .env thật.
process.env.TZ = 'Asia/Ho_Chi_Minh';
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'slothub-unit-test-secret';
process.env.PAYOS_CLIENT_ID = 'test-client';
process.env.PAYOS_API_KEY = 'test-key';
process.env.PAYOS_CHECKSUM_KEY = 'test-checksum';
process.env.SEPAY_WEBHOOK_KEY = 'test-sepay-key';
process.env.EMAIL_USER = 'noreply@slothub.test';
process.env.EMAIL_PASS = 'test';
delete process.env.BREVO_API_KEY;
