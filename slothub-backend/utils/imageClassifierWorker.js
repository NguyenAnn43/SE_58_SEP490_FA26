// Chạy huấn luyện trong luồng riêng — vòng lặp tính toán dài không làm treo API của server
const { parentPort, workerData } = require('worker_threads');
const { trainAndEvaluate } = require('./imageClassifier');

try {
    parentPort.postMessage({ ok: true, result: trainAndEvaluate(workerData) });
} catch (error) {
    parentPort.postMessage({ ok: false, error: error.message });
}
