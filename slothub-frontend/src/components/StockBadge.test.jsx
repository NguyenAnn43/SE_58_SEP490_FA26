import React from 'react';
import { render, screen } from '@testing-library/react';
import StockBadge from './StockBadge';

test('Phân biệt còn hàng, hết hàng và thiếu dữ liệu', () => {
  const { rerender } = render(<StockBadge count={12} />);
  expect(screen.getByRole('status').textContent).toContain('Còn 12 trong kho');
  rerender(<StockBadge count={0} />);
  expect(screen.getByRole('status').textContent).toContain('Hết món');
  rerender(<StockBadge />);
  expect(screen.getByRole('status').textContent).toContain('Chưa có số liệu');
});
