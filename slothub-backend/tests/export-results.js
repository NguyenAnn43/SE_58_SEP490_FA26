// Xuất kết quả Jest (--json) ra CSV để điền vào Test Report.
// Dùng: npx jest --runInBand --silent --json --outputFile=jest-results.json && node tests/export-results.js jest-results.json
const fs = require('fs');
const path = require('path');

const input = process.argv[2] || 'jest-results.json';
const output = process.argv[3] || path.join(__dirname, 'UNIT_TEST_RESULTS.csv');
const r = JSON.parse(fs.readFileSync(input, 'utf8'));
const stripAnsi = (s) => s.replace(/\u001b\[[0-9;]*m/g, '');

const rows = [['Test Case ID', 'Nhóm chức năng', 'Mô tả', 'Kết quả', 'File test', 'Ghi chú (lý do lỗi)']];
for (const suite of r.testResults) {
  const file = path.relative(path.join(__dirname, '..'), suite.name).split(path.sep).join('/');
  for (const t of suite.assertionResults) {
    const [, id, desc] = t.title.match(/^(\S+)\s+(.*)$/) || [null, '', t.title];
    const why = t.status === 'failed'
      ? stripAnsi(t.failureMessages[0] || '').split('\n').filter((l) => /Expected|Received/.test(l)).map((l) => l.trim()).join(' ; ')
      : '';
    rows.push([id, t.ancestorTitles.join(' › '), desc, t.status === 'passed' ? 'Passed' : 'Failed', file, why]);
  }
}
const csv = '﻿' + rows.map((row) => row.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\r\n');
fs.writeFileSync(output, csv);
console.log(`Tổng ${r.numTotalTests} test · Đạt ${r.numPassedTests} · Lỗi ${r.numFailedTests} → ${output}`);
