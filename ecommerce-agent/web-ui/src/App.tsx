import { useState } from 'react';
import { MessageCircle } from 'lucide-react';
import { Navbar } from './components/Navbar';
import { HeroBanner } from './components/HeroBanner';
import { ProductCard } from './components/ProductCard';
import { ProductDetail } from './components/ProductDetail';
import { CartPage } from './components/CartPage';
import { OrdersPage } from './components/OrdersPage';
import { AIAgent } from './components/AIAgent';
import { AdminDashboard } from './components/AdminDashboard';
import { Footer } from './components/Footer';
import { useCart } from './hooks/useCart';
import { useSearch } from './hooks/useSearch';
import { products } from './data/products';
import { categories } from './data/categories';
import { Product } from './types';

function App() {
  const { cart, addToCart, updateQuantity, removeItem, cartCount } = useCart();
  const { searchTerm, setSearchTerm, selectedCategory, setSelectedCategory, filteredProducts } = useSearch(products);
  const [selectedProduct, setSelectedProduct] = useState<Product | null>(null);
  const [showCart, setShowCart] = useState(false);
  const [showOrders, setShowOrders] = useState(false);
  const [showAI, setShowAI] = useState(false);
  const [showAdmin, setShowAdmin] = useState(false);

  return (
    <div className="min-h-screen bg-gray-100">
      <Navbar 
        onSearch={setSearchTerm} 
        cartCount={cartCount} 
        onCartClick={() => setShowCart(true)}
        onOrdersClick={() => setShowOrders(true)}
        onAdminClick={() => setShowAdmin(true)}
      />

      {!showCart && (
        <>
          <HeroBanner />
          
          {/* Category Section */}
          <div className="max-w-screen-2xl mx-auto px-4 -mt-32 relative z-10">
            <div className="bg-white rounded-lg p-6 shadow-lg mb-6">
              <h2 className="text-2xl font-bold mb-4">Shop by Category</h2>
              <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-4">
                {categories.map(cat => (
                  <div
                    key={cat.name}
                    onClick={() => setSelectedCategory(selectedCategory === cat.name ? '' : cat.name)}
                    className={`text-center p-6 rounded-lg cursor-pointer transition ${
                      selectedCategory === cat.name 
                        ? 'bg-orange-500 text-white' 
                        : 'bg-gray-50 hover:bg-gray-100'
                    }`}
                  >
                    <div className="text-4xl mb-2">{cat.icon}</div>
                    <div className="font-medium">{cat.name}</div>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* Products Section */}
          <div className="max-w-screen-2xl mx-auto px-4 py-8">
            <div className="mb-6">
              <h2 className="text-2xl font-bold">
                {searchTerm ? `Results for "${searchTerm}"` : selectedCategory || 'All Products'}
              </h2>
              <p className="text-gray-600">{filteredProducts.length} results</p>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-6">
              {filteredProducts.map(product => (
                <ProductCard
                  key={product.id}
                  product={product}
                  onAddToCart={addToCart}
                  onProductClick={setSelectedProduct}
                />
              ))}
            </div>
          </div>
        </>
      )}

      {/* Modals & Overlays */}
      {selectedProduct && (
        <ProductDetail
          product={selectedProduct}
          onClose={() => setSelectedProduct(null)}
          onAddToCart={(p) => {
            addToCart(p);
            setSelectedProduct(null);
          }}
        />
      )}

      {showCart && (
        <CartPage
          cart={cart}
          onClose={() => setShowCart(false)}
          onUpdateQuantity={updateQuantity}
          onRemoveItem={removeItem}
        />
      )}

      {showOrders && (
        <OrdersPage onClose={() => setShowOrders(false)} />
      )}

      {showAdmin && (
        <AdminDashboard onClose={() => setShowAdmin(false)} />
      )}

      {showAI && <AIAgent onClose={() => setShowAI(false)} onAddToCart={addToCart} />}

      {/* AI Chat Button */}
      <button
        onClick={() => setShowAI(true)}
        className="fixed bottom-4 right-4 bg-gradient-to-r from-blue-600 to-purple-600 text-white p-4 rounded-full shadow-2xl hover:scale-110 transition z-40"
      >
        <MessageCircle size={28} />
      </button>

      <Footer />
    </div>
  );
}

export default App;

