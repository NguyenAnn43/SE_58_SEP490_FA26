// MongoDB chạy trong bộ nhớ cho từng file test: không đụng tới database thật (máy / Atlas).
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

let mem;

const connect = async () => {
  mem = await MongoMemoryServer.create();
  await mongoose.connect(mem.getUri('slothub_test'));
};

const clear = async () => {
  await Promise.all(Object.values(mongoose.connection.collections).map((c) => c.deleteMany({})));
};

const close = async () => {
  await mongoose.disconnect();
  if (mem) await mem.stop();
};

/** Dùng trong 1 file test: beforeAll kết nối, afterEach xoá dữ liệu, afterAll đóng */
const useTestDb = () => {
  beforeAll(connect);
  afterEach(clear);
  afterAll(close);
};

module.exports = { connect, clear, close, useTestDb };
