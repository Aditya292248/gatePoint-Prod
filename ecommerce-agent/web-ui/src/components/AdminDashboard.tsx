import React, { useState, useEffect } from 'react';
import { X, Package, Truck, CheckCircle, Clock, RefreshCw } from 'lucide-react';
import { api } from '../services/api';

interface Order {
  id: string;
  orderNumber: string;
  totalAmount: number;
  status: string;
  createdAt: string;
  shippingAddress: string;
  deliveredAt?: string;
  items: any[];
}

interface AdminDashboardProps {
  onClose: () => void;
}

export const AdminDashboard: React.FC<AdminDashboardProps> = ({ onClose }) => {
  const [orders, setOrders] = useState<Order[]>([]);
  const [loading, setLoading] = useState(true);
  const [updatingOrder, setUpdatingOrder] = useState<string | null>(null);

  useEffect(() => {
    fetchAllOrders();
  }, []);

  const fetchAllOrders = async () => {
    try {
      setLoading(true);
      // Fetch orders for all customers
      const response = await fetch('http://localhost:3001/api/admin/orders');
      const data = await response.json();
      console.log('Admin: Fetched orders:', data);
      setOrders(data);
    } catch (error) {
      console.error('Failed to fetch orders:', error);
    } finally {
      setLoading(false);
    }
  };

  const updateOrderStatus = async (orderId: string, newStatus: string) => {
    try {
      setUpdatingOrder(orderId);
      const response = await fetch(`http://localhost:3001/api/admin/orders/${orderId}/status`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: newStatus }),
      });

      if (response.ok) {
        const updatedOrder = await response.json();
        console.log('Order updated:', updatedOrder);
        
        // Update the order in state immediately
        setOrders(prevOrders => 
          prevOrders.map(order => 
            order.id === orderId 
              ? { ...order, status: newStatus, deliveredAt: newStatus === 'DELIVERED' ? new Date().toISOString() : order.deliveredAt }
              : order
          )
        );
        
        // Also refresh to get latest data from server
        setTimeout(() => fetchAllOrders(), 500);
      } else {
        console.error('Failed to update order:', await response.text());
      }
    } catch (error) {
      console.error('Failed to update order:', error);
    } finally {
      setUpdatingOrder(null);
    }
  };

  const getStatusColor = (status: string) => {
    switch (status) {
      case 'DELIVERED':
        return 'bg-green-100 text-green-800';
      case 'SHIPPED':
      case 'OUT_FOR_DELIVERY':
        return 'bg-blue-100 text-blue-800';
      case 'CONFIRMED':
        return 'bg-yellow-100 text-yellow-800';
      default:
        return 'bg-gray-100 text-gray-800';
    }
  };

  const getStatusIcon = (status: string) => {
    switch (status) {
      case 'DELIVERED':
        return <CheckCircle size={16} className="text-green-600" />;
      case 'SHIPPED':
      case 'OUT_FOR_DELIVERY':
        return <Truck size={16} className="text-blue-600" />;
      default:
        return <Clock size={16} className="text-yellow-600" />;
    }
  };

  return (
    <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
      <div className="bg-white rounded-xl shadow-2xl max-w-6xl w-full max-h-[90vh] overflow-hidden flex flex-col">
        {/* Header */}
        <div className="bg-gradient-to-r from-purple-600 to-blue-600 text-white p-6 flex justify-between items-center">
          <div>
            <h2 className="text-2xl font-bold">Admin Dashboard</h2>
            <p className="text-purple-100 text-sm">Manage all orders and deliveries</p>
          </div>
          <button
            onClick={onClose}
            className="hover:bg-white/20 p-2 rounded-lg transition"
          >
            <X size={24} />
          </button>
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto p-6">
          {loading ? (
            <div className="flex items-center justify-center py-20">
              <RefreshCw className="animate-spin text-blue-500" size={48} />
            </div>
          ) : orders.length === 0 ? (
            <div className="text-center py-20">
              <Package size={64} className="mx-auto text-gray-300 mb-4" />
              <p className="text-xl font-semibold text-gray-700 mb-2">No orders in database</p>
              <p className="text-gray-500 mb-4">Place an order as a customer to see it here</p>
              <div className="text-sm text-left max-w-md mx-auto bg-blue-50 border border-blue-200 rounded-lg p-4">
                <p className="font-semibold text-blue-900 mb-2">💡 To create test orders:</p>
                <ol className="space-y-1 text-gray-700">
                  <li>1. Add products to cart</li>
                  <li>2. Go to cart and checkout</li>
                  <li>3. Orders will appear here</li>
                  <li>4. Click "Mark as Delivered" to enable refunds</li>
                </ol>
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              {orders.map((order) => (
                <div
                  key={order.id}
                  className="border border-gray-200 rounded-lg p-6 hover:shadow-md transition"
                >
                  <div className="flex items-start justify-between mb-4">
                    <div>
                      <div className="flex items-center gap-3 mb-2">
                        <h3 className="text-lg font-bold text-gray-900">
                          {order.orderNumber}
                        </h3>
                        <div className={`px-3 py-1 rounded-full text-xs font-semibold flex items-center gap-1 ${getStatusColor(order.status)}`}>
                          {getStatusIcon(order.status)}
                          {order.status}
                        </div>
                      </div>
                      <p className="text-sm text-gray-600">
                        {new Date(order.createdAt).toLocaleString()}
                      </p>
                      <p className="text-sm text-gray-600 mt-1">
                        📍 {order.shippingAddress}
                      </p>
                    </div>
                    <div className="text-right">
                      <p className="text-2xl font-bold text-green-700">
                        ${order.totalAmount.toFixed(2)}
                      </p>
                      <p className="text-xs text-gray-500">
                        {order.items?.length || 0} items
                      </p>
                    </div>
                  </div>

                  {/* Order Items */}
                  {order.items && order.items.length > 0 && (
                    <div className="mb-4 bg-gray-50 rounded-lg p-4">
                      <h4 className="text-sm font-semibold text-gray-700 mb-2">Items:</h4>
                      <div className="space-y-1">
                        {order.items.map((item, idx) => (
                          <div key={idx} className="text-sm text-gray-600">
                            • {item.product?.title || 'Product'} x{item.quantity} - ${item.priceAtTime?.toFixed(2)}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Action Buttons */}
                  <div className="flex gap-3">
                    {order.status === 'PENDING' && (
                      <button
                        onClick={() => updateOrderStatus(order.id, 'CONFIRMED')}
                        disabled={updatingOrder === order.id}
                        className="px-4 py-2 bg-yellow-500 hover:bg-yellow-600 text-white rounded-lg text-sm font-medium disabled:opacity-50 flex items-center gap-2"
                      >
                        {updatingOrder === order.id ? (
                          <>
                            <RefreshCw size={16} className="animate-spin" />
                            Updating...
                          </>
                        ) : (
                          <>
                            <CheckCircle size={16} />
                            Confirm Order
                          </>
                        )}
                      </button>
                    )}
                    
                    {(order.status === 'CONFIRMED' || order.status === 'PENDING') && (
                      <button
                        onClick={() => updateOrderStatus(order.id, 'SHIPPED')}
                        disabled={updatingOrder === order.id}
                        className="px-4 py-2 bg-blue-500 hover:bg-blue-600 text-white rounded-lg text-sm font-medium disabled:opacity-50 flex items-center gap-2"
                      >
                        {updatingOrder === order.id ? (
                          <>
                            <RefreshCw size={16} className="animate-spin" />
                            Updating...
                          </>
                        ) : (
                          <>
                            <Truck size={16} />
                            Mark as Shipped
                          </>
                        )}
                      </button>
                    )}
                    
                    {(order.status === 'SHIPPED' || order.status === 'OUT_FOR_DELIVERY' || order.status === 'CONFIRMED' || order.status === 'PENDING') && (
                      <button
                        onClick={() => updateOrderStatus(order.id, 'DELIVERED')}
                        disabled={updatingOrder === order.id}
                        className="px-4 py-2 bg-green-500 hover:bg-green-600 text-white rounded-lg text-sm font-medium disabled:opacity-50 flex items-center gap-2"
                      >
                        {updatingOrder === order.id ? (
                          <>
                            <RefreshCw size={16} className="animate-spin" />
                            Updating...
                          </>
                        ) : (
                          <>
                            <CheckCircle size={16} />
                            Mark as Delivered
                          </>
                        )}
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

