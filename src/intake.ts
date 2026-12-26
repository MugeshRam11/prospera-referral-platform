export type Answers = Record<string, string | number | boolean>;
export type Field = [string, string, (string[] | number)?, number?];
type Section = [string, Field[]];
export const policy = { version: 'illustrative-1', card: 0.05, dbr: 0.5, ltv: 0.8 };
export function estimate(a: Answers, p = policy) {
  const n = Number(a.years) * 12,
    r = Number(a.rate) / 1200,
    v = Number(a.price),
    cash = Number(a.deposit);
  const factor = r ? r / -Math.expm1(-n * Math.log1p(r)) : 1 / n;
  const card = Number(a.cards) * p.card,
    fixed = card + Number(a.loans),
    income = Number(a.income);
  const loan = v - cash,
    emi = loan * factor,
    capacity = Math.max(0, income * p.dbr - fixed) / factor;
  const results = {
    card,
    loan,
    emi,
    interest: emi * n - loan,
    ltv: (100 * loan) / v,
    dbr: (100 * (emi + fixed)) / income,
    capacity,
    cashLimitedPrice: cash / (1 - p.ltv),
    purchaseCapacity: Math.min(capacity + cash, cash / (1 - p.ltv)),
  };
  if (loan <= 0 || !Object.values(results).every(Number.isFinite)) return;
  return results;
}
export function sections(type: string, a: Answers, slug = '', quota?: number | null): Section[] {
  const nationality: Field = ['nationality', 'Nationality'];
  const timeline: Field = ['timeline', 'Timeline', ['Immediately', 'One month', 'Three months', 'Exploring']];
  switch (type) {
    case 'MORTGAGE':
      return [
        [
          'Applicant & Income Profile',
          [
            ['residency', 'Residency status', ['UAE Expat', 'UAE National', 'Non-resident']],
            nationality,
            ['age', 'Age', 1, 120],
            ['employment', 'Employment', ['Salaried', 'Self-employed']],
            ['income', 'Monthly net income (AED)', 1],
          ],
        ],
        [
          'Existing Liabilities',
          [
            ['loans', 'Monthly loan instalments including mortgages (AED)', 0],
            ['cards', 'Total credit-card limits (AED)', 0],
          ],
        ],
        [
          'Property & Loan Terms',
          [
            ['purpose', 'Purpose', ['Purchase', 'Refinance', 'Equity release enquiry']],
            ['propertyType', 'Property type'],
            ['price', 'Property value (AED)', 1],
            ['order', 'Property ownership', ['First', 'Additional']],
            ['stage', 'Completion', ['Ready', 'Off-plan']],
            [
              'deposit',
              a.purpose === 'Purchase' ? 'Available down payment (AED)' : 'Available equity (AED)',
              0,
            ],
            ['rate', 'Annual interest / profit rate (%)', 0, 100],
            ['years', 'Requested tenure (years)', 1, 100],
            ['lender', 'Preferred lender (optional)'],
            timeline,
          ],
        ],
      ];
    case 'COMPANY_FORMATION':
      return [
        [
          'Contact & Activity',
          [
            nationality,
            ['country', 'Residence country'],
            ['activity', 'Business activity'],
            ['company', 'Company', ['New', 'Existing']],
          ],
        ],
        [
          'Structure & Visas',
          [
            ['zone', 'Structure', ['Mainland', 'Free Zone', 'Offshore', 'Not Sure']],
            ['jurisdiction', a.zone === 'Free Zone' ? 'Preferred free zone' : 'Preferred jurisdiction'],
            ['directors', 'Directors', 1],
            ['shareholders', 'Shareholders', 1],
            ['visas', 'Visa count' + (quota != null ? ' · Package includes ' + quota : ''), 0],
          ],
        ],
        [
          'Office & Timeline',
          [
            ['office', 'Office', ['No office', 'Flexi-desk', 'Private office', 'Warehouse', 'Not sure']],
            timeline,
            ['budget', 'Setup budget (AED)', 0],
            ['start', 'Expected start date (optional)'],
            ['comments', 'Additional comments (optional)'],
          ],
        ],
      ];
    case 'GOLDEN_VISA':
      return [
        [
          'Applicant',
          [
            nationality,
            ['residency', 'Residency status'],
            ['route', 'Pathway', ['Property', 'Investment', 'Professional', 'Other / unsure']],
            ...(['Property', 'Investment'].includes(String(a.route))
              ? [['investment', 'Investment or property details'] as Field]
              : []),
            ['dependants', 'Dependants', 0],
            ['help', 'Assistance required'],
          ],
        ],
      ];
    case 'REAL_ESTATE':
      return [
        [
          'Property brief',
          [
            ['chosen', 'Already selected a property?', ['Yes', 'No']],
            ['intent', 'Intent', ['Buy', 'Sell', 'Rent', 'Invest']],
            timeline,
            ...(a.chosen === 'No'
              ? ([
                  ['stage', 'Category', ['Off-plan', 'Ready', 'Resale', 'Commercial', 'Other']],
                  ['minimum', 'Minimum budget (AED)', 0],
                  ['maximum', 'Maximum budget (AED)', 1],
                  ['locations', 'Preferred locations'],
                  ['propertyType', 'Property type'],
                  ['bedrooms', 'Bedrooms or N/A'],
                ] as Field[])
              : []),
          ],
        ],
      ];
    default:
      return [
        [
          /bank|account/i.test(slug) ? 'Banking' : 'Advisory',
          [
            [
              'scope',
              /bank|account/i.test(slug)
                ? 'Account type and banking needs'
                : 'Business context and objectives',
            ],
            ['support', 'Support requested'],
            timeline,
          ],
        ],
      ];
  }
}
export function problem(f: Field, v: unknown) {
  const [, label, rule, max = 9999999999] = f;
  if (v == null || String(v).trim() === '') return label.includes('optional') ? '' : 'Required';
  if (typeof rule === 'number')
    return !/^\d+(\.\d{1,2})?$/.test(String(v)) ||
      Number(v) < rule ||
      Number(v) > max ||
      (['age', 'years', 'directors', 'shareholders', 'visas', 'dependants'].includes(f[0]) &&
        !Number.isInteger(Number(v)))
      ? 'Enter a valid number from ' + rule + ' to ' + max
      : '';
  return typeof v !== 'string' || v.length > 500 || (rule && !rule.includes(v)) ? 'Invalid answer' : '';
}
