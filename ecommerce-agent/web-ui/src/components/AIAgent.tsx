import React, { useState } from 'react';
import { MessageCircle, X, Send, Plus, Check, Package, Truck, CheckCircle, Clock } from 'lucide-react';
import { Message, Product } from '../types';
import { api } from '../services/api';

interface AIAgentProps {
  onClose: () => void;
  onAddToCart: (product: Product) => void;
}

interface Order {
  id: string;
  orderNumber: string;
  status: string;
  totalAmount: number;
  itemCount: number;
  createdAt: string;
  trackingNumber?: string;
  items?: any[];
}

interface AIMessage extends Message {
  products?: Product[];
  orders?: Order[];
}

export const AIAgent: React.FC<AIAgentProps> = ({ onClose, onAddToCart }) => {
  const [messages, setMessages] = useState<AIMessage[]>([
    {
      role: 'assistant',
      content: "Hello! I'm your ShopZone AI assistant. I can help you find products, answer questions, compare prices, and make recommendations. What are you looking for?"
    }
  ]);
  const [input, setInput] = useState('');
  const [isTyping, setIsTyping] = useState(false);
  const [addingProductId, setAddingProductId] = useState<number | null>(null);

  const handleSend = async () => {
    if (!input.trim()) return;
    
    const userMessage = input;
    setMessages(prev => [...prev, { role: 'user', content: userMessage }]);
    setInput('');
    setIsTyping(true);

    try {
      // Call the real Conduit agent API with conversation history!
      // Make sure to only send string content in history
      const history = messages.map((message) => {
        if (typeof message.content === 'string') {
          return { role: message.role, content: message.content };
        }

        const structured = message.content as { response?: string } | null;
        return { role: message.role, content: structured?.response ?? '' };
      });
      const result = await api.queryAI(userMessage, history);
      
      console.log('API Result:', result);
      
      // Handle both string responses and structured object responses
      let content: string;
      let products: Product[] = [];
      let orders: Order[] = [];
      
      if (typeof result === 'string') {
        content = result;
      } else if (result && typeof result === 'object') {
        content = result.response || '';
        products = result.products || [];
        orders = result.orders || [];
      } else {
        content = String(result);
      }
      
      console.log('Extracted - Content:', content, 'Orders:', orders, 'Products:', products);
      
      setMessages(prev => [...prev, { 
        role: 'assistant', 
        content,
        products,
        orders
      }]);
    } catch (error) {
      setMessages(prev => [...prev, { 
        role: 'assistant', 
        content: "Sorry, I'm having trouble connecting to the AI assistant. Please make sure the backend is running." 
      }]);
    } finally {
      setIsTyping(false);
    }
  };

  const handleKeyPress = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      handleSend();
    }
  };

  const handleAddToCart = (product: Product) => {
    setAddingProductId(product.id);
    onAddToCart(product);
    
    // Reset after animation
    setTimeout(() => {
      setAddingProductId(null);
    }, 600);
  };

  return (
    <div className="fixed bottom-4 right-4 w-96 h-[600px] bg-white rounded-lg shadow-2xl flex flex-col z-50 border">
      <div className="bg-gradient-to-r from-blue-600 to-purple-600 text-white p-4 rounded-t-lg flex justify-between items-center">
        <div className="flex items-center gap-2">
          <MessageCircle size={24} />
          <div>
            <h3 className="font-bold">AI Assistant</h3>
            <p className="text-xs opacity-90">Always here to help</p>
          </div>
        </div>
        <button
          onClick={onClose}
          className="hover:bg-white hover:bg-opacity-20 p-1 rounded"
        >
          <X size={20} />
        </button>
      </div>
      <div className="flex-1 overflow-y-auto p-4 space-y-4 bg-gray-50">
        {messages.map((msg, idx) => {
          // Handle case where content might be an object with {response, orders, products}
          const messageContent = typeof msg.content === 'string' ? msg.content : (msg.content as any)?.response || '';
          const messageOrders = msg.orders || (msg.content as any)?.orders || [];
          const messageProducts = msg.products || (msg.content as any)?.products || [];
          
          return (
          <div key={idx} className="space-y-2">
            <div
              className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}
            >
              <div
                className={`max-w-[80%] p-3 rounded-lg ${
                  msg.role === 'user'
                    ? 'bg-blue-600 text-white'
                    : 'bg-white border'
                }`}
              >
                <p className="text-sm whitespace-pre-line">
                  {messageContent}
                </p>
              </div>
            </div>
            
            {/* Product Cards */}
            {messageProducts && messageProducts.length > 0 && (
              <div className="grid grid-cols-2 gap-2 mt-2">
                {messageProducts.map((product: Product) => (
                  <div key={product.id} className="bg-white border rounded-lg p-2 hover:shadow-md transition">
                    <img
                      src={product.image}
                      alt={product.title}
                      className="w-full h-24 object-cover rounded mb-2 bg-gray-100"
                      onError={(e) => {
                        // Fallback to placeholder if image fails to load
                        (e.target as HTMLImageElement).src = `https://placehold.co/400x400/e5e7eb/6b7280?text=${encodeURIComponent(product.brand)}`;
                      }}
                    />
                    <h4 className="text-xs font-medium line-clamp-2 mb-1" title={product.title}>{product.title}</h4>
                    <div className="flex items-center justify-between">
                      <span className="text-sm font-bold text-green-700">${product.price}</span>
                      <button
                        onClick={() => handleAddToCart(product)}
                        className={`p-1 rounded text-xs flex items-center gap-1 transition-all duration-200 ${
                          addingProductId === product.id
                            ? 'bg-green-500 text-white scale-95 shadow-inner'
                            : 'bg-yellow-400 hover:bg-yellow-500 hover:scale-105 active:scale-95'
                        }`}
                        title="Add to cart"
                        disabled={addingProductId === product.id}
                      >
                        {addingProductId === product.id ? (
                          <>
                            <Check size={12} />
                            Added!
                          </>
                        ) : (
                          <>
                            <Plus size={12} />
                            Add
                          </>
                        )}
                      </button>
                    </div>
                    <div className="text-xs text-gray-500 mt-1">⭐ {product.rating}</div>
                  </div>
                ))}
              </div>
            )}

            {/* Order Cards - Beautiful Display */}
            {messageOrders && messageOrders.length > 0 && (
              <div className="space-y-3 mt-3">
                {messageOrders.map((order: Order) => (
                  <div key={order.id} className="bg-gradient-to-br from-blue-50 to-purple-50 border-2 border-blue-200 rounded-xl p-4 hover:shadow-lg transition-all">
                    <div className="flex items-start justify-between mb-3">
                      <div className="flex items-center gap-2">
                        <div className="bg-blue-500 p-2 rounded-lg">
                          <Package className="text-white" size={20} />
                        </div>
                        <div>
                          <div className="font-bold text-gray-900">{order.orderNumber}</div>
                          <div className="text-xs text-gray-600">
                            {new Date(order.createdAt).toLocaleDateString('en-US', { 
                              month: 'short', day: 'numeric', year: 'numeric' 
                            })}
                          </div>
                        </div>
                      </div>
                      <div className={`px-3 py-1 rounded-full text-xs font-semibold flex items-center gap-1 ${
                        order.status === 'DELIVERED' ? 'bg-green-100 text-green-700' :
                        order.status === 'SHIPPED' || order.status === 'OUT_FOR_DELIVERY' ? 'bg-blue-100 text-blue-700' :
                        order.status === 'PENDING' ? 'bg-yellow-100 text-yellow-700' :
                        'bg-gray-100 text-gray-700'
                      }`}>
                        {order.status === 'DELIVERED' ? <CheckCircle size={14} /> :
                         order.status === 'SHIPPED' || order.status === 'OUT_FOR_DELIVERY' ? <Truck size={14} /> :
                         <Clock size={14} />}
                        {order.status}
                      </div>
                    </div>
                    
                    <div className="grid grid-cols-2 gap-3 text-sm mb-3">
                      <div className="bg-white/70 rounded-lg p-2">
                        <div className="text-xs text-gray-600 mb-1">Total Amount</div>
                        <div className="font-bold text-lg text-green-700">${order.totalAmount.toFixed(2)}</div>
                      </div>
                      <div className="bg-white/70 rounded-lg p-2">
                        <div className="text-xs text-gray-600 mb-1">Items</div>
                        <div className="font-bold text-lg text-blue-700">{order.itemCount} item{order.itemCount !== 1 ? 's' : ''}</div>
                      </div>
                    </div>
                    
                    {order.trackingNumber && (
                      <div className="bg-white/70 rounded-lg p-2 flex items-center gap-2">
                        <Truck className="text-blue-600" size={16} />
                        <div className="flex-1">
                          <div className="text-xs text-gray-600">Tracking Number</div>
                          <div className="font-mono text-xs font-semibold text-gray-900">{order.trackingNumber}</div>
                        </div>
                      </div>
                    )}
                  </div>
                ))}
                <div className="text-xs text-center text-gray-600 mt-2">
                  💡 Click <strong>"Returns & Orders"</strong> in the menu for full details
                </div>
              </div>
            )}
          </div>
          );
        })}
        {isTyping && (
          <div className="flex justify-start">
            <div className="bg-white border p-3 rounded-lg">
              <div className="flex gap-1">
                <div className="w-2 h-2 bg-gray-400 rounded-full animate-bounce"></div>
                <div className="w-2 h-2 bg-gray-400 rounded-full animate-bounce" style={{ animationDelay: '0.1s' }}></div>
                <div className="w-2 h-2 bg-gray-400 rounded-full animate-bounce" style={{ animationDelay: '0.2s' }}></div>
              </div>
            </div>
          </div>
        )}
      </div>
      <div className="p-4 border-t bg-white rounded-b-lg">
        <div className="flex gap-2">
          <input
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyPress={handleKeyPress}
            placeholder="Ask me anything..."
            className="flex-1 border rounded-lg px-4 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
          <button
            onClick={handleSend}
            className="bg-blue-600 hover:bg-blue-700 text-white p-2 rounded-lg"
          >
            <Send size={20} />
          </button>
        </div>
      </div>
    </div>
  );
};

