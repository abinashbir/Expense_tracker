/**
 * Rule-based + user-learned automatic categorization mapped to existing categories.
 */

const CATEGORY_KEYWORD_RULES = [
  {
    categoryNames: ['Food'],
    keywords: [
      'zomato', 'swiggy', 'dominos', 'domino', 'pizza hut', 'kfc', 'mcdonald',
      'burger king', 'starbucks', 'cafe', 'coffee', 'chai', 'tea', 'bakery',
      'biryani', 'restaurant', 'dining', 'dhaba', 'hotel', 'blinkit', 'zepto',
      'instamart', 'bigbasket', 'grofers', 'dmart', 'eats', 'food', 'kitchen',
      'sweet', 'haldiram', 'bikaner', 'subway',
    ],
  },
  {
    categoryNames: ['Transport'],
    keywords: [
      'uber', 'rapido', 'ola', 'irctc', 'metro', 'redbus', 'abhibus', 'indigo',
      'air india', 'vistara', 'akasa', 'spicejet', 'makemytrip', 'goibibo',
      'petrol', 'diesel', 'fuel', 'hpcl', 'bpcl', 'iocl', 'indian oil', 'shell',
      'fastag', 'toll', 'parking', 'cab', 'auto', 'railway', 'rail', 'cab',
    ],
  },
  {
    categoryNames: ['Bills'],
    keywords: [
      'airtel', 'jio', 'vodafone', 'vi ', 'bsnl', 'recharge', 'prepaid', 'postpaid',
      'broadband', 'fibernet', 'act ', 'hathway', 'tata play', 'dth', 'dishtv',
      'electricity', 'power', 'bescom', 'msedcl', 'tata power', 'adani electricity',
      'torrent power', 'water', 'gas', 'indane', 'hp gas', 'bharat gas', 'mahanagar gas',
      'igl', 'bbps', 'billdesk', 'bill pay', 'rent', 'maintenance', 'insurance', 'lic',
    ],
  },
  {
    categoryNames: ['Shopping'],
    keywords: [
      'amazon', 'flipkart', 'myntra', 'ajio', 'nykaa', 'meesho', 'reliance retail',
      'trends', 'decathlon', 'croma', 'vijay sales', 'apple', 'ikea', 'westside',
      'zudio', 'pantaloons', 'lifestyle', 'shoppers stop', 'tata cliq', 'firstcry',
      'lenskart', 'store', 'mart', 'bazaar', 'mall', 'retail', 'supermarket',
    ],
  },
  {
    categoryNames: ['Entertainment'],
    keywords: [
      'netflix', 'spotify', 'prime video', 'hotstar', 'disney', 'bookmyshow',
      'pvr', 'inox', 'cinema', 'movie', 'playstation', 'xbox', 'steam', 'youtube',
      'sonyliv', 'zee5', 'jiosaavn', 'gaana', 'gaming', 'club',
    ],
  },
  {
    categoryNames: ['Health'],
    keywords: [
      'apollo', 'pharmeasy', '1mg', 'netmeds', 'medplus', 'hospital', 'clinic',
      'pharmacy', 'medical', 'medicine', 'chemist', 'diagnostic', 'pathology',
      'thyrocare', 'lal path', 'practo', 'dental', 'doctor', 'health', 'gym', 'cult',
    ],
  },
];

export function normalizeMerchantKey(counterparty = '', vpa = '') {
  const source = String(counterparty || vpa || '').trim();
  if (!source) return '';
  // If it's a UPI VPA, strip bank handle when meaningful (e.g. zomato@okaxis -> zomato)
  const localPart = source.includes('@') ? source.split('@')[0] : source;
  return localPart
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Categorize a parsed transaction into one of the app's existing categories.
 */
export function categorizeTransaction(
  { counterparty = '', vpa = '', notes = '', paymentMethod = '' },
  categories = [],
  merchantRules = []
) {
  const fallbackCategory =
    categories.find((c) => c.name.toLowerCase() === 'other') ||
    categories.find((c) => c.name.toLowerCase() === 'miscellaneous') ||
    categories[categories.length - 1] ||
    null;

  const merchantKey = normalizeMerchantKey(counterparty, vpa);
  const searchHaystack = ` ${[counterparty, vpa, notes, merchantKey]
    .filter(Boolean)
    .join(' ')
    .toLowerCase()
    .replace(/[^a-z0-9\s@]/g, ' ')} `;

  // 1. User-learned merchant-category rules take highest priority
  if (merchantKey && merchantRules.length > 0) {
    const exactRule = merchantRules.find((r) => r.merchant_key === merchantKey);
    if (exactRule) {
      const cat = categories.find((c) => c.id === exactRule.category_id);
      if (cat) {
        return {
          categoryId: cat.id,
          categoryName: cat.name,
          confidence: 'high',
          matchedBy: 'user_rule',
          merchantKey,
        };
      }
    }

    const partialRule = merchantRules.find(
      (r) =>
        r.merchant_key.length >= 3 &&
        (merchantKey.includes(r.merchant_key) || r.merchant_key.includes(merchantKey))
    );
    if (partialRule) {
      const cat = categories.find((c) => c.id === partialRule.category_id);
      if (cat) {
        return {
          categoryId: cat.id,
          categoryName: cat.name,
          confidence: 'high',
          matchedBy: 'user_rule',
          merchantKey,
        };
      }
    }
  }

  // 2. Built-in merchant keyword rules mapped onto existing categories
  for (const rule of CATEGORY_KEYWORD_RULES) {
    const matchedKeyword = rule.keywords.find((kw) => {
      const cleanKw = kw.trim().toLowerCase();
      return searchHaystack.includes(` ${cleanKw}`) || searchHaystack.includes(`${cleanKw} `);
    });
    if (matchedKeyword) {
      const targetCat = categories.find((c) =>
        rule.categoryNames.some((n) => n.toLowerCase() === c.name.toLowerCase())
      );
      if (targetCat) {
        return {
          categoryId: targetCat.id,
          categoryName: targetCat.name,
          confidence: 'high',
          matchedBy: 'keyword',
          merchantKey,
        };
      }
    }
  }

  // 3. Match user's custom category names directly if mentioned in counterparty
  for (const cat of categories) {
    if (cat.is_default) continue;
    const catName = cat.name.toLowerCase().trim();
    if (catName.length >= 3 && searchHaystack.includes(` ${catName} `)) {
      return {
        categoryId: cat.id,
        categoryName: cat.name,
        confidence: 'medium',
        matchedBy: 'custom_category_name',
        merchantKey,
      };
    }
  }

  // 4. Fallback to "Other"
  return {
    categoryId: fallbackCategory?.id ?? null,
    categoryName: fallbackCategory?.name ?? 'Other',
    confidence: counterparty ? 'low' : 'none',
    matchedBy: 'fallback',
    merchantKey,
  };
}
