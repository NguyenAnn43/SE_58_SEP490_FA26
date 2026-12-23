import { render, screen } from '@testing-library/react';
import { LocaleProvider } from '../context/LocaleContext';
import FoodCard from './FoodCard';

jest.mock('./FavoriteButton', () => () => null);

const item = (over) => ({
  _id: 'm1', name: 'Phở Bò', price: 40000, isAvailable: true, vendorIsOpen: true,
  vendor: { name: 'Phở HN' }, countInStock: 37, ...over,
});
const show = (over) => render(<LocaleProvider><FoodCard item={item(over)} onAdd={() => {}} /></LocaleProvider>);

test('hiện số phần còn lại hôm nay của món', () => {
  show();
  expect(screen.getByTestId('stock-left')).toHaveTextContent('Còn 37 phần');
});

test('nhắc "Chỉ còn N phần" khi sắp hết', () => {
  show({ countInStock: 3 });
  expect(screen.getByTestId('stock-left')).toHaveTextContent('Chỉ còn 3 phần');
});

test('món hết thì không hiện số lượng, chỉ hiện Tạm hết món', () => {
  show({ countInStock: 0 });
  expect(screen.queryByTestId('stock-left')).toBeNull();
  expect(screen.getByText('Tạm hết món')).toBeInTheDocument();
});
