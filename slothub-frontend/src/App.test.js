import { render, screen } from '@testing-library/react';
import App from './App';

// CRA's Jest resolver does not follow the router v7 package exports.
jest.mock('react-router-dom', () => {
  global.TextEncoder = require('util').TextEncoder;
  return jest.requireActual('react-router');
}, { virtual: true });

jest.mock('./pages/Home', () => () => <main>SlotHub home</main>);

test('routes guests to Home at the root URL', async () => {
  render(<App />);
  expect(await screen.findByRole('main')).toHaveTextContent('SlotHub home');
});
