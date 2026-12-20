const mongoose = require('mongoose');

const cartSchema = new mongoose.Schema({
    user: { 
        type: mongoose.Schema.Types.ObjectId, 
        ref: 'User', 
        required: true,
        unique: true // Mỗi user chỉ có duy nhất 1 giỏ hàng
    },
    items: [{
        menuItem: { 
            type: mongoose.Schema.Types.ObjectId, 
            ref: 'MenuItem',
            required: true
        },
        quantity: { 
            type: Number, 
            default: 1,
            min: [1, 'Số lượng tối thiểu là 1']
        }
    }],
    totalPrice: { 
        type: Number, 
        default: 0 
    }
}, { timestamps: true });

// 🌟 FIX LỖI: Dùng async/await thì KHÔNG truyền tham số next()
// Thêm try...catch để đảm bảo không bị sập nếu có 1 món ăn bị xóa khỏi DB
cartSchema.pre('save', async function() {
    try {
        const MenuItem = mongoose.model('MenuItem');
        const itemIds = this.items.map(({ menuItem }) => menuItem?._id || menuItem);
        const ids = itemIds.filter(Boolean);
        const products = ids.length ? await MenuItem.find({ _id: { $in: ids } }).select('price').lean() : [];
        const prices = new Map(products.map(({ _id, price }) => [String(_id), price]));
        this.totalPrice = this.items.reduce((total, item, index) => (
            total + (prices.get(String(itemIds[index])) || 0) * item.quantity
        ), 0);
    } catch (error) {
        console.error("❌ Lỗi khi tính tổng tiền giỏ hàng:", error);
    }
});

module.exports = mongoose.model('Cart', cartSchema);
