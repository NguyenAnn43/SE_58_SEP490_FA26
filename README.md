# SlotHub

SlotHub is a campus meal ordering platform where students order canteen food and choose a pickup time slot. It was built by a team of 4 as a software engineering capstone at FPT University.

## Features

**Students**
- Browse menus, save favorites and order for a chosen pickup slot
- Pay by wallet or payOS
- Meal plans, dish reviews, forum and chat with stalls

**Vendors**
- Manage the store profile, opening hours and menu; pause the store
- Handle orders and filter them by pickup slot
- Confirm pickups with QR or code
- Revenue analytics, demand statistics and Excel export
- Wallet and withdrawals

**Administrators**
- Manage users and vendors
- Cash-flow dashboard and system configuration

## Tech stack

| Area | Technologies |
| --- | --- |
| Frontend | React, React Router, Axios, Recharts, Socket.io client |
| Backend | Node.js, Express, Socket.io, JWT, Google sign-in |
| Database | MongoDB with Mongoose |
| Services | payOS, Cloudinary, Google Gemini, Brevo / Gmail |
| Testing | Jest, React Testing Library |

## Getting started

You need Node.js, npm and a MongoDB instance (local or Atlas).

```bash
git clone https://github.com/NguyenAnn43/SE_58_SEP490_FA26.git
cd SE_58_SEP490_FA26
```

### Backend

```bash
cd slothub-backend
npm install
cp .env.example .env   # then fill in the values
npm run dev            # http://localhost:5000
```

Set at least `MONGODB_URI` and `JWT_SECRET`. Payments, image upload, email, Google sign-in and the chatbot need their own keys (see `.env.example`).

Optional demo data:

```bash
node seedDemo.js
```

**Warning:** this deletes all data in the target database (`slothub_demo` by default) before seeding. Point `MONGODB_URI` to that database to see the data.

### Frontend

In a second terminal, from the project root:

```bash
cd slothub-frontend
npm install
npm start              # http://localhost:3000
```

### Tests

```bash
cd slothub-backend
npm test
```

## Deployment

See [DEPLOY.md](DEPLOY.md) for MongoDB Atlas, Render and Vercel.

## My contribution (Nguyễn Bảo Anh)

I was in charge of the vendor role.

- Built most of the vendor backend: store profile, opening hours, store pausing and menu APIs
- Developed revenue analytics, revenue history and Excel report export
- Implemented order payment settlement (95% to the vendor, 5% platform fee)
- Added pickup-slot filtering for vendor orders, dish reviews based on order history and automatic forum vouchers
