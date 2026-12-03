// Đăng nhập / đăng ký / quên mật khẩu / phân quyền (controllers/authController, middlewares/authMiddleware)
jest.mock('../../utils/sendEmail', () => jest.fn().mockResolvedValue({}));
const crypto = require('crypto');
const sendEmail = require('../../utils/sendEmail');
const User = require('../../models/User');
const Vendor = require('../../models/Vendor');
const auth = require('../../controllers/authController');
const { protect, authorize } = require('../../middlewares/authMiddleware');
const authRoutes = require('../../routes/authRoutes');
const { useTestDb } = require('../helpers/db');
const { makeUser, call, tokenFor, mockRes } = require('../helpers/factory');

useTestDb();

const mockGoogle = (profile) => {
  global.fetch = jest.fn().mockResolvedValue({ json: async () => profile });
};

describe('Đăng nhập Google cho sinh viên (UC-01 / UC-04)', () => {
  test('AUTH-01 Email Google đã xác minh, lần đầu → tạo tài khoản sinh viên', async () => {
    mockGoogle({ email: 'sv.moi@fpt.edu.vn', email_verified: true, name: 'SV Mới', sub: 'g-1', picture: 'p.png' });
    const res = await call(auth.googleLogin, { body: { access_token: 'tok' } });
    expect(res.statusCode).toBe(201);
    expect(res.body.token).toBeTruthy();
    expect(res.body.user.role).toBe('student');
  });
  test('AUTH-04 Đăng nhập lại cùng email → dùng lại tài khoản cũ, không tạo trùng', async () => {
    mockGoogle({ email: 'sv@fpt.edu.vn', email_verified: true, name: 'SV', sub: 'g-2' });
    await call(auth.googleLogin, { body: { access_token: 'tok' } });
    const res = await call(auth.googleLogin, { body: { access_token: 'tok' } });
    expect(res.statusCode).toBe(200);
    expect(await User.countDocuments({ email: 'sv@fpt.edu.vn' })).toBe(1);
  });
  test('AUTH-02 Email Google chưa xác minh → từ chối, không tạo tài khoản', async () => {
    mockGoogle({ email: 'chua.xacminh@gmail.com', email_verified: false });
    const res = await call(auth.googleLogin, { body: { access_token: 'tok' } });
    expect(res.statusCode).toBe(401);
    expect(await User.countDocuments({})).toBe(0);
  });
  test('AUTH-03 Thiếu access token (huỷ cửa sổ Google) → báo lỗi 400', async () => {
    const res = await call(auth.googleLogin, { body: {} });
    expect(res.statusCode).toBe(400);
  });
  test('AUTH-07 Máy chủ Google lỗi → trả lỗi, không tạo phiên đăng nhập', async () => {
    global.fetch = jest.fn().mockRejectedValue(new Error('Google 503'));
    const res = await call(auth.googleLogin, { body: { access_token: 'tok' } });
    expect(res.statusCode).toBe(500);
    expect(res.body.token).toBeUndefined();
  });
});

describe('Đăng nhập bằng mật khẩu (admin / chủ quầy)', () => {
  test('AUTH-15 Admin đúng mật khẩu → nhận token', async () => {
    const admin = await makeUser('admin');
    const res = await call(auth.login, { body: { email: admin.email, password: 'Secret@123' } });
    expect(res.statusCode).toBe(200);
    expect(res.body.token).toBeTruthy();
  });
  test('AUTH-16 Sai mật khẩu → 401', async () => {
    const admin = await makeUser('admin');
    const res = await call(auth.login, { body: { email: admin.email, password: 'sai' } });
    expect(res.statusCode).toBe(401);
  });
  test('AUTH-06 Sinh viên đăng nhập bằng mật khẩu → bị chặn, hướng sang Google', async () => {
    const sv = await makeUser('student', { password: 'Secret@123' });
    const res = await call(auth.login, { body: { email: sv.email, password: 'Secret@123' } });
    expect(res.statusCode).toBe(403);
  });
  test('AUTH-17 Chủ quầy chưa được admin duyệt → không đăng nhập được', async () => {
    const owner = await makeUser('vendor_owner', { isApproved: false });
    const res = await call(auth.login, { body: { email: owner.email, password: 'Secret@123' } });
    expect(res.statusCode).toBe(403);
  });
  test('AUTH-18 Bỏ trống email/mật khẩu → 400', async () => {
    const res = await call(auth.login, { body: { email: '' } });
    expect(res.statusCode).toBe(400);
  });
});

describe('Đăng ký mở quầy (UC-03)', () => {
  test('VREG-01 Đăng ký đủ thông tin → tạo chủ quầy chờ duyệt + quầy', async () => {
    const res = await call(auth.registerVendor, {
      body: { name: 'Chủ A', vendorName: 'Quầy A', email: 'a@quay.vn', password: 'Secret@123' },
    });
    expect(res.statusCode).toBe(201);
    const owner = await User.findOne({ email: 'a@quay.vn' });
    expect(owner.isApproved).toBe(false);
    expect(await Vendor.countDocuments({ owner: owner._id })).toBe(1);
  });
  test('VREG-02 Email đã tồn tại → 400', async () => {
    const u = await makeUser('vendor_owner');
    const res = await call(auth.registerVendor, {
      body: { name: 'X', vendorName: 'Q', email: u.email, password: 'Secret@123' },
    });
    expect(res.statusCode).toBe(400);
  });
  test('VREG-03 Thiếu tên quầy → báo lỗi 400 và KHÔNG tạo tài khoản mồ côi', async () => {
    const res = await call(auth.registerVendor, {
      body: { name: 'Chủ B', email: 'b@quay.vn', password: 'Secret@123' },
    });
    expect(res.statusCode).toBe(400);
    expect(await User.countDocuments({ email: 'b@quay.vn' })).toBe(0);
  });
});

describe('Quên / đặt lại mật khẩu bằng OTP email', () => {
  const requestOtp = async (user) => {
    sendEmail.mockClear();
    const res = await call(auth.forgotPassword, { body: { email: user.email } });
    const otp = sendEmail.mock.calls[0]?.[0]?.message.match(/(\d{6})/)?.[1];
    return { res, otp };
  };
  test('AUTH-12 Chủ quầy yêu cầu OTP → email chứa mã 6 số được gửi', async () => {
    const owner = await makeUser('vendor_owner');
    const { res, otp } = await requestOtp(owner);
    expect(res.statusCode).toBe(200);
    expect(otp).toMatch(/^\d{6}$/);
  });
  test('AUTH-19 Sinh viên (đăng nhập Google) không dùng được quên mật khẩu', async () => {
    const sv = await makeUser('student');
    const res = await call(auth.forgotPassword, { body: { email: sv.email } });
    expect(res.statusCode).toBe(400);
  });
  test('AUTH-13 Nhập sai OTP → không đổi được mật khẩu', async () => {
    const owner = await makeUser('vendor_owner');
    await requestOtp(owner);
    const res = await call(auth.resetPassword, { body: { resetToken: '000000', newPassword: 'NewPass@1' } });
    expect(res.statusCode).toBe(400);
  });
  test('AUTH-20 OTP đúng → đổi mật khẩu, đăng nhập bằng mật khẩu mới được', async () => {
    const owner = await makeUser('vendor_owner');
    const { otp } = await requestOtp(owner);
    const r1 = await call(auth.resetPassword, { body: { resetToken: otp, newPassword: 'NewPass@1' } });
    expect(r1.statusCode).toBe(200);
    const r2 = await call(auth.login, { body: { email: owner.email, password: 'NewPass@1' } });
    expect(r2.statusCode).toBe(200);
  });
  test('AUTH-14 Dùng lại OTP đã dùng → bị từ chối', async () => {
    const owner = await makeUser('vendor_owner');
    const { otp } = await requestOtp(owner);
    await call(auth.resetPassword, { body: { resetToken: otp, newPassword: 'NewPass@1' } });
    const again = await call(auth.resetPassword, { body: { resetToken: otp, newPassword: 'Other@123' } });
    expect(again.statusCode).toBe(400);
  });
  test('AUTH-21 OTP quá 15 phút → hết hạn', async () => {
    const owner = await makeUser('vendor_owner');
    const otp = '123456';
    await User.updateOne({ _id: owner._id }, {
      resetPasswordToken: crypto.createHash('sha256').update(otp).digest('hex'),
      resetPasswordExpire: new Date(Date.now() - 60 * 1000),
    });
    const res = await call(auth.resetPassword, { body: { resetToken: otp, newPassword: 'NewPass@1' } });
    expect(res.statusCode).toBe(400);
  });
});

describe('Phiên đăng nhập & phân quyền (middlewares/authMiddleware)', () => {
  const runProtect = async (headers) => {
    const req = { headers };
    const res = mockRes();
    const next = jest.fn();
    await protect(req, res, next);
    return { req, res, next };
  };
  test('AUTH-08 Token hợp lệ → vào được API, nạp đúng người dùng', async () => {
    const sv = await makeUser('student');
    const { req, next } = await runProtect({ authorization: `Bearer ${tokenFor(sv)}` });
    expect(next).toHaveBeenCalled();
    expect(String(req.user._id)).toBe(String(sv._id));
  });
  test('AUTH-22 Không có token → 401', async () => {
    const { res, next } = await runProtect({});
    expect(res.statusCode).toBe(401);
    expect(next).not.toHaveBeenCalled();
  });
  test('AUTH-05 Token bị sửa chữ ký → 401', async () => {
    const sv = await makeUser('student');
    const { res } = await runProtect({ authorization: `Bearer ${tokenFor(sv)}x` });
    expect(res.statusCode).toBe(401);
  });
  test('AUTH-09 Token đã hết hạn → 401', async () => {
    const jwt = require('jsonwebtoken');
    const sv = await makeUser('student');
    const expired = jwt.sign({ id: sv._id, role: 'student', exp: Math.floor(Date.now() / 1000) - 60 }, process.env.JWT_SECRET);
    const { res } = await runProtect({ authorization: `Bearer ${expired}` });
    expect(res.statusCode).toBe(401);
  });
  test('AUTH-11 Sinh viên gọi API chỉ dành cho admin → 403', async () => {
    const sv = await makeUser('student');
    const res = mockRes();
    const next = jest.fn();
    authorize('admin')({ user: sv }, res, next);
    expect(res.statusCode).toBe(403);
    expect(next).not.toHaveBeenCalled();
  });
  test('AUTH-10 Có API đăng xuất phía server (POST /api/auth/logout) để thu hồi token', () => {
    const paths = authRoutes.stack.filter((l) => l.route).map((l) => `${Object.keys(l.route.methods)[0].toUpperCase()} ${l.route.path}`);
    expect(paths).toContain('POST /logout');
  });
});
