// Email nhận món phải hiện giờ Việt Nam kể cả khi máy chủ chạy UTC (Render).
// Jest không đổi được múi giờ khi đang chạy → chạy tiến trình Node con với TZ=UTC.
const { execFileSync } = require('child_process');
const path = require('path');

const renderInUtc = (startAt, expiresAt, slot) => execFileSync(process.execPath, ['-e', `
  const { buildOrderBlock } = require(${JSON.stringify(path.join(__dirname, '../../utils/pickupEmail'))});
  process.stdout.write(JSON.stringify({
    serverHour: new Date('2026-12-24T16:59:59.999Z').getHours(),
    html: buildOrderBlock({ _id: '6b2ba90c2fc7c251c935d077', otpCode: '1234', items: [], totalPrice: 0,
      pickupSlot: ${JSON.stringify(slot)}, pickupSlotStartAt: new Date(${JSON.stringify(startAt)}),
      pickupCodeExpiresAt: new Date(${JSON.stringify(expiresAt)}) }, 'Quầy'),
  }));
`], { env: { ...process.env, TZ: 'UTC' } }).toString();

describe('Giờ trong email nhận món (server chạy UTC)', () => {
  test('TZ-01 Hạn mã 23:59 giờ VN không bị hiện thành 16:59', () => {
    const { serverHour, html } = JSON.parse(renderInUtc('2026-12-24T10:30:00+07:00', '2026-12-24T23:59:59.999+07:00', '10:30 - 11:00'));
    expect(serverHour).toBe(16); // đúng là đang giả lập máy chủ UTC
    expect(html).toContain('Hết hạn: <strong>23:59 24-12</strong>');
  });

  test('TZ-02 Khung giờ sáng sớm (06:30 VN = 23:30 UTC hôm trước) vẫn ghi đúng ngày nhận', () => {
    const { html } = JSON.parse(renderInUtc('2026-12-24T06:30:00+07:00', '2026-12-24T23:59:59.999+07:00', '06:30 - 07:00'));
    expect(html).toContain('Nhận món: Thứ 5, 24/12 · 06:30 - 07:00');
  });
});
