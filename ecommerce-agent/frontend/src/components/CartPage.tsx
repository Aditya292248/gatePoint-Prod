import React, { useState, useEffect } from 'react';
import { X, ShoppingCart } from 'lucide-react';
import { CartItem } from '../types';
import { api } from '../services/api';

interface CartPageProps {
  cart: CartItem[];
  onClose: () => void;
  onUpdateQuantity: (productId: number, quantity: number) => void;
  onRemoveItem: (productId: number) => void;
}

export const CartPage: React.FC<CartPageProps> = ({ cart, onClose, onUpdateQuantity, onRemoveItem }) => {
  const [isCheckingOut, setIsCheckingOut] = useState(false);
  const [checkoutError, setCheckoutError] = useState('');
  const [orderSuccess, setOrderSuccess] = useState(false);
  const [shippingAddress, setShippingAddress] = useState('123 Main St, New York, NY 10001');
  const [activeDiscount, setActiveDiscount] = useState<{ percent: number; amount: number } | null>(null);
  
  const subtotal = cart.reduce((sum, item) => sum + item.price * item.quantity, 0);
  const totalItems = cart.reduce((sum, item) => sum + item.quantity, 0);
  const discountAmount = activeDiscount ? subtotal * (activeDiscount.percent / 100) : 0;
  const total = subtotal - discountAmount;

  useEffect(() => {
    // Fetch active discount when cart opens
    const fetchDiscount = async () => {
      try {
        const data = await api.getActiveDiscount();
        console.log('Fetched discount data:', data);
        console.log('Discount object:', data.discount);
        console.log('Type:', typeof data.discount);
        if (data.discount && typeof data.discount === 'object' && 'percent' in data.discount) {
          setActiveDiscount(data.discount);
          console.log('✅ Discount set:', data.discount);
        } else {
          console.log('❌ No valid discount found');
        }
      } catch (error) {
        console.error('Failed to fetch discount:', error);
      }
    };
    fetchDiscount();
  }, []);

  const handleCheckout = async () => {
    setIsCheckingOut(true);
    setCheckoutError('');
    
    try {
      await api.checkout(shippingAddress, 'pm_card_visa');
      setOrderSuccess(true);
      setTimeout(() => {
        onClose();
        window.location.reload(); // Refresh to clear cart
      }, 2000);
    } catch (error: any) {
      setCheckoutError(error.message || 'Checkout failed');
    } finally {
      setIsCheckingOut(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-gray-100 z-50 overflow-y-auto">
      <div className="bg-white border-b">
        <div className="max-w-screen-xl mx-auto px-4 py-4 flex justify-between items-center">
          <h2 className="text-2xl font-medium">Shopping Cart</h2>
          <button onClick={onClose} className="hover:bg-gray-100 p-2 rounded-full">
            <X size={28} />
          </button>
        </div>
      </div>
      <div className="max-w-screen-xl mx-auto px-4 py-6">
        {cart.length === 0 ? (
          <div className="bg-white rounded-lg p-12 text-center">
            <ShoppingCart size={64} className="mx-auto text-gray-300 mb-4" />
            <h3 className="text-2xl font-medium mb-2">Your cart is empty</h3>
            <button
              onClick={onClose}
              className="bg-yellow-400 hover:bg-yellow-500 text-black font-medium px-8 py-2 rounded-lg mt-4"
            >
              Continue Shopping
            </button>
          </div>
        ) : (
          <div className="grid lg:grid-cols-3 gap-6">
            <div className="lg:col-span-2 space-y-4">
              {cart.map(item => (
                <div key={item.id} className="bg-white rounded-lg p-4 flex gap-4">
                  <img
                    src={item.image}
                    alt={item.title}
                    className="w-32 h-32 object-cover rounded"
                  />
                  <div className="flex-1">
                    <h3 className="font-medium mb-2">{item.title}</h3>
                    <div className="text-xl font-semibold text-green-700 mb-2">
                      ${item.price}
                    </div>
                    <div className="flex items-center gap-4">
                      <div className="flex items-center border rounded">
                        <button
                          onClick={() => onUpdateQuantity(item.id, Math.max(1, item.quantity - 1))}
                          className="px-3 py-1 hover:bg-gray-100"
                        >
                          -
                        </button>
                        <span className="px-4 py-1 border-x">{item.quantity}</span>
                        <button
                          onClick={() => onUpdateQuantity(item.id, item.quantity + 1)}
                          className="px-3 py-1 hover:bg-gray-100"
                        >
                          +
                        </button>
                      </div>
                      <button
                        onClick={() => onRemoveItem(item.id)}
                        className="text-blue-600 hover:text-orange-600 text-sm"
                      >
                        Delete
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
            <div className="lg:col-span-1">
              <div className="bg-white rounded-lg p-6 sticky top-4">
                <div className="text-lg mb-2">
                  Subtotal ({totalItems} items): <span className="font-bold">${subtotal.toFixed(2)}</span>
                </div>
                
                {activeDiscount && (
                  <>
                    <div className="text-sm text-green-700 font-semibold mb-2 flex justify-between items-center bg-green-50 px-3 py-2 rounded">
                      <span>💰 Discount ({activeDiscount.percent}%):</span>
                      <span>-${discountAmount.toFixed(2)}</span>
                    </div>
                    <div className="text-xl mb-4 flex justify-between items-center pt-2 border-t">
                      <span className="font-bold">Total:</span>
                      <span className="font-bold text-green-700">${total.toFixed(2)}</span>
                    </div>
                  </>
                )}
                
                {!activeDiscount && (
                  <div className="mb-4 text-sm text-gray-500">
                    💡 Ask the AI assistant for a discount!
                  </div>
                )}
                
                {orderSuccess && (
                  <div className="mb-4 p-3 bg-green-100 text-green-800 rounded-lg text-sm">
                    ✅ Order placed successfully!
                  </div>
                )}
                
                {checkoutError && (
                  <div className="mb-4 p-3 bg-red-100 text-red-800 rounded-lg text-sm">
                    ❌ {checkoutError}
                  </div>
                )}
                
                <div className="mb-4">
                  <label className="block text-sm font-medium mb-2">Shipping Address</label>
                  <input
                    type="text"
                    value={shippingAddress}
                    onChange={(e) => setShippingAddress(e.target.value)}
                    className="w-full border rounded-lg px-3 py-2 text-sm"
                    placeholder="Enter shipping address"
                  />
                </div>
                
                <button 
                  onClick={handleCheckout}
                  disabled={isCheckingOut || orderSuccess}
                  className="w-full bg-yellow-400 hover:bg-yellow-500 text-black font-medium py-3 rounded-lg disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {isCheckingOut ? 'Processing...' : 'Proceed to checkout'}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

