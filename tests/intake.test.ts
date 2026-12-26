import { it, expect } from 'vitest';
import { estimate, sections, problem, policy } from '../src/intake';
const inputs = {
  income: 20000,
  loans: 500,
  cards: 10000,
  price: 1000000,
  deposit: 200000,
  years: 20,
  rate: 0,
};
it('separates cash and income constraints and computes zero-rate EMI', () => {
  expect(estimate(inputs)).toMatchObject({
    loan: 800000,
    emi: 800000 / 240,
    card: 500,
    capacity: 2160000,
    ltv: 80,
  });
  expect(estimate(inputs)?.purchaseCapacity).toBeCloseTo(1000000);
  expect(estimate({ ...inputs, income: 2000 })?.purchaseCapacity).toBe(200000);
  expect(estimate(inputs, { ...policy, card: 0.1 })?.card).toBe(1000);
  expect(estimate({ ...inputs, deposit: 1000000 })).toBeUndefined();
});
it('renders relevant wizard questions', () => {
  expect(sections('COMPANY_FORMATION', { zone: 'Free Zone' }, '', 3).flat(3)).toContain(
    'Preferred free zone',
  );
  expect(sections('MORTGAGE', {})).toHaveLength(3);
  expect(sections('GOLDEN_VISA', { route: 'Professional' }).flat(3)).not.toContain('investment');
  expect(sections('REAL_ESTATE', { chosen: 'No' }).flat(3)).toContain('locations');
  expect(sections('REAL_ESTATE', { chosen: 'Yes' }).flat(3)).not.toContain('locations');
  expect(sections('CORPORATE_ADVISORY', {}, 'banking')[0][0]).toBe('Banking');
  expect(problem(['years', 'Years', 1], '1.1')).toBeTruthy();
});
