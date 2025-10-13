export interface Product {
  id: number;
  title: string;
  brand: string;
  price: number;
  originalPrice?: number;
  rating: number;
  reviews: number;
  image: string;
  category: string;
  prime: boolean;
  description: string;
}

export interface CartItem extends Product {
  quantity: number;
}

export interface Category {
  name: string;
  icon: string;
}

export interface HeroBanner {
  bg: string;
  text: string;
  subtext: string;
}

export interface Message {
  role: 'user' | 'assistant';
  content: string;
}

