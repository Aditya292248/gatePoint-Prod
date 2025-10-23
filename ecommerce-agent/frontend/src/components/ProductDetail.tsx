import React from 'react';
import { X } from 'lucide-react';
import { Product } from '../types';
import { StarRating } from './StarRating';

interface ProductDetailProps {
  product: Product;
  onClose: () => void;
  onAddToCart: (product: Product) => void;
}

export const ProductDetail: React.FC<ProductDetailProps> = ({ product, onClose, onAddToCart }) => {
  return (
    <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4 overflow-y-auto">
      <div className="bg-white rounded-lg max-w-6xl w-full my-8">
        <div className="sticky top-0 bg-white border-b px-6 py-4 flex justify-between items-center">
          <h2 className="text-xl font-semibold">Product Details</h2>
          <button onClick={onClose} className="hover:bg-gray-100 p-2 rounded-full">
            <X size={28} />
          </button>
        </div>
        <div className="p-6">
          <div className="grid md:grid-cols-2 gap-8">
            <img
              src={product.image}
              alt={product.title}
              className="w-full rounded-lg border"
            />
            <div className="space-y-4">
              <div className="text-sm text-blue-600">Visit {product.brand} Store</div>
              <h1 className="text-2xl font-medium">{product.title}</h1>
              <div className="border-t border-b py-4">
                <StarRating rating={product.rating} reviews={product.reviews} />
              </div>
              <div className="flex items-baseline gap-2">
                <span className="text-3xl font-medium">${product.price}</span>
                {product.originalPrice && (
                  <span className="text-lg text-gray-500 line-through">
                    ${product.originalPrice}
                  </span>
                )}
              </div>
              {product.prime && (
                <div className="text-blue-600">
                  <span className="font-bold text-lg">Prime</span> FREE delivery Tomorrow
                </div>
              )}
              <div className="text-green-700 font-medium">In Stock</div>
              <button
                onClick={() => onAddToCart(product)}
                className="w-full bg-yellow-400 hover:bg-yellow-500 text-black font-medium py-3 rounded-lg"
              >
                Add to Cart
              </button>
              <button className="w-full bg-orange-500 hover:bg-orange-600 text-white font-medium py-3 rounded-lg">
                Buy Now
              </button>
              <div className="border-t pt-4">
                <h3 className="font-semibold mb-2">About this item</h3>
                <p className="text-sm text-gray-700">{product.description}</p>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

