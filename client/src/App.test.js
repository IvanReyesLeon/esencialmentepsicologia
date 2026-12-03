import { render, screen } from '@testing-library/react';
import { HelmetProvider } from 'react-helmet-async';
import App from './App';

// CRA resets mock implementations before every test.
beforeEach(() => {
  window.scrollTo = jest.fn();
  window.IntersectionObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  global.fetch = jest.fn(() => new Promise(() => {}));
});

test('renders the public shell with its navigation', () => {
  render(<HelmetProvider><App /></HelmetProvider>);
  expect(screen.getAllByRole('navigation').length).toBeGreaterThan(0);
  expect(screen.getByRole('contentinfo')).toBeInTheDocument();
});
