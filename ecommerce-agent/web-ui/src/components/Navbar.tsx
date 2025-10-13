import React, { useState } from 'react';
import { ShoppingCart, Search, MapPin, Menu, X } from 'lucide-react';
import { CustomerProfileSelector } from './CustomerProfileSelector';

interface NavbarProps {
  onSearch: (term: string) => void;
  cartCount: number;
  onCartClick: () => void;
  onOrdersClick: () => void;
  onAdminClick: () => void;
}

export const Navbar: React.FC<NavbarProps> = ({ onSearch, cartCount, onCartClick, onOrdersClick, onAdminClick }) => {
  const [searchTerm, setSearchTerm] = useState('');
  const [showSignIn, setShowSignIn] = useState(false);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onSearch(searchTerm);
  };

  return (
    <>
      <nav className="bg-gray-900 text-white">
        <div className="max-w-screen-2xl mx-auto px-4">
          <div className="flex items-center justify-between h-16">
            <div className="flex items-center gap-4">
              <h1 className="text-2xl font-bold">ShopZone</h1>
              <div className="hidden md:flex items-center gap-2 text-sm hover:border px-2 py-1 cursor-pointer">
                <MapPin size={20} />
                <div>
                  <div className="text-xs text-gray-300">Deliver to</div>
                  <div className="font-bold">Boston 02101</div>
                </div>
              </div>
            </div>
            <form onSubmit={handleSubmit} className="flex-1 max-w-2xl mx-4">
              <div className="flex">
                <input
                  type="text"
                  placeholder="Search ShopZone"
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  className="flex-1 px-4 py-2 text-black rounded-l-md focus:outline-none"
                />
                <button
                  type="submit"
                  className="bg-orange-400 hover:bg-orange-500 px-4 py-2 rounded-r-md"
                >
                  <Search size={20} />
                </button>
              </div>
            </form>
            <div className="flex items-center gap-6">
              <CustomerProfileSelector />
              <div
                className="hidden md:block text-sm hover:border px-2 py-1 cursor-pointer"
                onClick={() => setShowSignIn(true)}
              >
                <div className="text-xs">Hello, Sign in</div>
                <div className="font-bold">Account & Lists</div>
              </div>
              <div 
                className="hidden md:block text-sm hover:border px-2 py-1 cursor-pointer"
                onClick={onOrdersClick}
              >
                <div className="text-xs">Returns</div>
                <div className="font-bold">& Orders</div>
              </div>
              <div
                className="flex items-center gap-1 hover:border px-2 py-1 cursor-pointer"
                onClick={onCartClick}
              >
                <div className="relative">
                  <ShoppingCart size={28} />
                  {cartCount > 0 && (
                    <span className="absolute -top-1 -right-1 bg-orange-500 text-white text-xs font-bold rounded-full h-5 w-5 flex items-center justify-center">
                      {cartCount}
                    </span>
                  )}
                </div>
                <span className="font-bold">Cart</span>
              </div>
            </div>
          </div>
        </div>
        <div className="bg-gray-800 border-t border-gray-700">
          <div className="max-w-screen-2xl mx-auto px-4">
            <div className="flex items-center gap-6 h-10 text-sm">
              <div className="flex items-center gap-2 hover:border px-2 py-1 cursor-pointer">
                <Menu size={20} />
                <span className="font-bold">All</span>
              </div>
              <div className="hover:border px-2 py-1 cursor-pointer">Today's Deals</div>
              <div className="hover:border px-2 py-1 cursor-pointer">Customer Service</div>
              <div className="hover:border px-2 py-1 cursor-pointer">Gift Cards</div>
              <div 
                className="hover:border px-2 py-1 cursor-pointer bg-purple-600 hover:bg-purple-700 rounded font-bold"
                onClick={onAdminClick}
              >
                👑 Admin
              </div>
            </div>
          </div>
        </div>
      </nav>
      {showSignIn && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
          <div className="bg-white rounded-lg p-8 max-w-md w-full mx-4 relative">
            <button
              onClick={() => setShowSignIn(false)}
              className="absolute top-4 right-4 hover:bg-gray-100 p-2 rounded-full"
            >
              <X size={24} />
            </button>
            <h2 className="text-2xl font-semibold mb-6">Sign in</h2>
            <input
              type="text"
              placeholder="Email or phone"
              className="w-full border rounded px-3 py-2 mb-4"
            />
            <button className="w-full bg-yellow-400 hover:bg-yellow-500 text-black font-medium py-2 rounded">
              Continue
            </button>
          </div>
        </div>
      )}
    </>
  );
};

