import { Product } from '../types';

export function generateAIResponse(query: string, products: Product[]): string {
  const lowerQuery = query.toLowerCase();

  // Laptop search
  if (lowerQuery.includes('laptop') || lowerQuery.includes('computer') || lowerQuery.includes('macbook')) {
    const laptops = products.filter(p => 
      p.title.toLowerCase().includes('laptop') || 
      p.title.toLowerCase().includes('macbook') || 
      p.title.toLowerCase().includes('dell')
    );
    if (laptops.length > 0) {
      return `I found ${laptops.length} laptops:\n\n${laptops.map(l => 
        `• ${l.title} - $${l.price} (${l.rating}⭐)`
      ).join('\n')}\n\nWould you like more details?`;
    }
  }

  // Budget search
  if (lowerQuery.includes('cheap') || lowerQuery.includes('budget') || lowerQuery.includes('under')) {
    const budget = products.filter(p => p.price < 50).slice(0, 5);
    return `Budget-friendly options under $50:\n\n${budget.map(p => 
      `• ${p.title} - $${p.price}`
    ).join('\n')}\n\nAll great value!`;
  }

  // Audio products
  if (lowerQuery.includes('headphone') || lowerQuery.includes('earbud') || lowerQuery.includes('audio')) {
    const audio = products.filter(p => 
      p.title.toLowerCase().includes('earbud') || 
      p.title.toLowerCase().includes('headphone') || 
      p.title.toLowerCase().includes('headset')
    );
    return `Audio products:\n\n${audio.map(a => 
      `• ${a.title} - $${a.price} (${a.reviews.toLocaleString()} reviews)`
    ).join('\n')}`;
  }

  // Recommendations
  if (lowerQuery.includes('recommend') || lowerQuery.includes('best') || lowerQuery.includes('popular')) {
    const topRated = products.filter(p => p.rating >= 4.7).slice(0, 5);
    return `Top-rated products:\n\n${topRated.map(p => 
      `• ${p.title} - $${p.price} (${p.rating}⭐)`
    ).join('\n')}\n\nAll highly rated!`;
  }

  // Electronics category
  if (lowerQuery.includes('electronics')) {
    const electronics = products.filter(p => p.category === 'Electronics').slice(0, 6);
    return `Electronics (${products.filter(p => p.category === 'Electronics').length} items):\n\n${electronics.map(e => 
      `• ${e.title} - $${e.price}`
    ).join('\n')}`;
  }

  // Kids/Toys
  if (lowerQuery.includes('toy') || lowerQuery.includes('kid') || lowerQuery.includes('child')) {
    const toys = products.filter(p => p.category === 'Toys');
    return `Kids' products:\n\n${toys.map(t => 
      `• ${t.title} - $${t.price} (${t.rating}⭐)`
    ).join('\n')}\n\nSafe & educational!`;
  }

  // Prime
  if (lowerQuery.includes('prime') || lowerQuery.includes('delivery')) {
    return `All products support Prime delivery! Free 2-day shipping on everything. Look for the Prime badge!`;
  }

  // Default response
  return `I can help you:\n• Search for products\n• Browse categories (Electronics, Fashion, Books, Home, Toys, Sports)\n• Get recommendations\n• Compare prices\n• Check reviews\n\nWhat would you like to explore?`;
}

