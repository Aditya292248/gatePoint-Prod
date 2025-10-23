import React from 'react';

export const Footer: React.FC = () => {
  return (
    <footer className="bg-gray-800 text-white mt-12">
      <div className="max-w-screen-2xl mx-auto px-4 py-8">
        <div className="grid grid-cols-2 md:grid-cols-4 gap-8 mb-8">
          <div>
            <h3 className="font-bold mb-4">Get to Know Us</h3>
            <ul className="space-y-2 text-sm text-gray-300">
              <li className="hover:underline cursor-pointer">About Us</li>
              <li className="hover:underline cursor-pointer">Careers</li>
            </ul>
          </div>
          <div>
            <h3 className="font-bold mb-4">Make Money</h3>
            <ul className="space-y-2 text-sm text-gray-300">
              <li className="hover:underline cursor-pointer">Sell on ShopZone</li>
              <li className="hover:underline cursor-pointer">Advertise</li>
            </ul>
          </div>
          <div>
            <h3 className="font-bold mb-4">Payment</h3>
            <ul className="space-y-2 text-sm text-gray-300">
              <li className="hover:underline cursor-pointer">Shop with Points</li>
              <li className="hover:underline cursor-pointer">Credit Card</li>
            </ul>
          </div>
          <div>
            <h3 className="font-bold mb-4">Help</h3>
            <ul className="space-y-2 text-sm text-gray-300">
              <li className="hover:underline cursor-pointer">Your Account</li>
              <li className="hover:underline cursor-pointer">Help Center</li>
            </ul>
          </div>
        </div>
        <div className="border-t border-gray-700 pt-8 text-center text-sm text-gray-400">
          <p>&copy; 2025 ShopZone. All rights reserved.</p>
        </div>
      </div>
    </footer>
  );
};

