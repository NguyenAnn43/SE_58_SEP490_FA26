import React from 'react';
import { Package } from 'lucide-react';

export default function StockBadge({ count }) {
  const known = Number.isFinite(count) && count >= 0;
  const color = !known ? 'bg-gray-100 text-gray-700'
    : count === 0 ? 'bg-red-100 text-red-800' : 'bg-emerald-100 text-emerald-800';
  return (
    <span role="status" className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-bold ${color}`}>
      <Package size={14} aria-hidden="true" />
      {!known ? 'Chưa có số liệu tồn kho' : count === 0 ? 'Hết món · 0 trong kho' : `Còn ${count.toLocaleString('vi-VN')} trong kho`}
    </span>
  );
}
