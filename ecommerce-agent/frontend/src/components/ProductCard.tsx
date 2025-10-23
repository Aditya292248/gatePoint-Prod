import React, { useState } from 'react';
import { Check } from 'lucide-react';
import { Product } from '../types';
import { StarRating } from './StarRating';

interface ProductCardProps {
  product: Product;
  onAddToCart: (product: Product) => void;
  onProductClick: (product: Product) => void;
}

export const ProductCard: React.FC<ProductCardProps> = ({ product, onAddToCart, onProductClick }) => {
  const [isAdding, setIsAdding] = useState(false);

  const handleAddToCart = (e: React.MouseEvent) => {
    e.stopPropagation();
    setIsAdding(true);
    onAddToCart(product);
    
    setTimeout(() => {
      setIsAdding(false);
    }, 800);
  };

  return (
    <div
      className="bg-white border rounded-lg p-4 hover:shadow-xl transition cursor-pointer"
      onClick={() => onProductClick(product)}
    >
      <div className="relative overflow-hidden rounded-lg mb-3">
        <img
          src={product.image}
          alt={product.title}
          className="w-full h-64 object-cover hover:scale-105 transition-transform duration-300"
        />
        {product.prime && (
          <div className="absolute top-2 left-2 bg-blue-600 text-white text-xs font-bold px-2 py-1 rounded">
            Prime
          </div>
        )}
      </div>
      <h3 className="text-sm font-normal line-clamp-2 mb-2">{product.title}</h3>
      <StarRating rating={product.rating} reviews={product.reviews} />
      <div className="flex items-baseline gap-2 mt-2">
        <span className="text-2xl font-medium">${product.price}</span>
        {product.originalPrice && (
          <span className="text-sm text-gray-500 line-through">${product.originalPrice}</span>
        )}
      </div>
      <button
        onClick={handleAddToCart}
        disabled={isAdding}
        className={`w-full font-medium py-2 rounded-lg mt-3 transition-all duration-300 flex items-center justify-center gap-2 ${
          isAdding
            ? 'bg-green-500 text-white scale-95 shadow-inner'
            : 'bg-yellow-400 hover:bg-yellow-500 text-black hover:scale-105 active:scale-95'
        }`}
      >
        {isAdding ? (
          <>
            <Check size={18} className="animate-bounce" />
            Added to Cart!
          </>
        ) : (
          'Add to Cart'
        )}
      </button>
    </div>
  );
};

