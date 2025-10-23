import React, { useState, useEffect } from 'react';
import { X, Package, Truck, CheckCircle, XCircle, Clock, RefreshCw, DollarSign, AlertCircle } from 'lucide-react';
import { api } from '../services/api';

interface Order {
  id: string;
  orderNumber: string;
  totalAmount: number;
  itemCount: number;
  status: string;
  shippingAddress: string;
  createdAt: string;
  deliveredAt?: string;
  items: Array<{
    product: {
      title: string;
      brand: string;
      imageUrl: string;
    };
    quantity: number;
    priceAtTime: number;
  }>;
  delivery?: {
    status: string;
    trackingNumber: string;
    estimatedDate?: string;
  };
  refunds?: Array<{
    status: string;
    amount: number;
    reason: string;
  }>;
}

interface OrdersPageProps {
  onClose: () => void;
}

export const OrdersPage: React.FC<OrdersPageProps> = ({ onClose }) => {
  const [orders, setOrders] = useState<Order[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedOrder, setSelectedOrder] = useState<Order | null>(null);
  const [refundReason, setRefundReason] = useState('');
  const [refundMessage, setRefundMessage] = useState('');
  const [refundStatus, setRefundStatus] = useState<'success' | 'warning' | 'error' | ''>('');
  const [isRequestingRefund, setIsRequestingRefund] = useState(false);

  useEffect(() => {
    fetchOrders();
  }, []);

  const fetchOrders = async () => {
    try {
      const data = await api.getUserOrders();
      setOrders(data);
    } catch (error) {
      console.error('Failed to fetch orders:', error);
    } finally {
      setLoading(false);
    }
  };

  const requestRefund = async (orderId: string) => {
    setIsRequestingRefund(true);
    setRefundMessage('');
    setRefundStatus('');

    if (!refundReason.trim()) {
      setRefundStatus('error');
      setRefundMessage('Please provide a reason for the refund before submitting your request.');
      setIsRequestingRefund(false);
      return;
    }

    try {
      const result = await api.requestRefund(orderId, refundReason);

      if (result.status === 'approved') {
        setRefundStatus('success');
        setRefundMessage(
          `Refund approved! You will receive $${result.amount.toFixed(2)} within 5-7 business days.`,
        );
      } else if (result.status === 'pending_approval') {
        setRefundStatus('warning');
        setRefundMessage('Your refund request requires manager approval. We will email you within 24 hours.');
      } else if (result.status === 'denied') {
        setRefundStatus('error');
        setRefundMessage(
          `Refund denied: ${result.policyReason || 'This order does not qualify for a refund per our policy.'}`,
        );
      }

      await fetchOrders(); // Refresh orders
    } catch (error: any) {
      if (error.message.includes('PENDING_APPROVAL')) {
        setRefundStatus('warning');
        setRefundMessage('Your refund request requires manager approval. We will email you within 24 hours.');
      } else if (error.message.includes('DENIED')) {
        setRefundStatus('error');
        setRefundMessage('Refund denied per company policy. Please contact customer support for more information.');
      } else {
        setRefundStatus('error');
        setRefundMessage(`Refund request failed: ${error.message}`);
      }
    } finally {
      setIsRequestingRefund(false);
    }
  };

  const getStatusIcon = (status: string) => {
    switch (status.toUpperCase()) {
      case 'DELIVERED':
        return <CheckCircle className="text-green-500" size={20} />;
      case 'SHIPPED':
      case 'OUT_FOR_DELIVERY':
        return <Truck className="text-blue-500" size={20} />;
      case 'CANCELLED':
      case 'REFUNDED':
        return <XCircle className="text-red-500" size={20} />;
      default:
        return <Clock className="text-yellow-500" size={20} />;
    }
  };

  const canRequestRefund = (order: Order) => {
    // Can only request refund if delivered and no existing refund
    return order.status === 'DELIVERED' && (!order.refunds || order.refunds.length === 0);
  };

  return (
    <div className="fixed inset-0 bg-white z-50 overflow-y-auto">
      {/* Amazon-style Header */}
      <div className="bg-gray-900 text-white sticky top-0 z-10">
        <div className="max-w-screen-xl mx-auto px-4 py-3 flex justify-between items-center">
          <div className="flex items-center gap-6">
            <h1 className="text-2xl font-bold">ShopZone</h1>
            <button 
              onClick={onClose}
              className="text-white hover:text-orange-400 transition-colors"
            >
              ← Back to Shopping
            </button>
          </div>
          <button 
            onClick={onClose} 
            className="hover:bg-gray-800 p-2 rounded transition-colors"
          >
            <X size={24} />
          </button>
        </div>
      </div>
      
      {/* Page Title */}
      <div className="bg-white border-b">
        <div className="max-w-screen-xl mx-auto px-4 py-6">
          <h2 className="text-3xl font-normal text-gray-900">Your Orders</h2>
        </div>
      </div>

      <div className="max-w-screen-xl mx-auto px-4 py-6">
        {loading ? (
          <div className="flex flex-col items-center justify-center py-20">
            <div className="bg-white rounded-2xl p-8 shadow-lg">
              <RefreshCw className="animate-spin mx-auto mb-4 text-blue-500" size={56} />
              <p className="text-gray-600 font-medium">Loading your orders...</p>
            </div>
          </div>
        ) : orders.length === 0 ? (
          <div className="flex items-center justify-center py-20">
            <div className="bg-white rounded-2xl p-12 text-center shadow-xl max-w-md">
              <div className="bg-gradient-to-br from-blue-100 to-purple-100 w-24 h-24 rounded-full flex items-center justify-center mx-auto mb-6">
                <Package size={48} className="text-blue-600" />
              </div>
              <h3 className="text-3xl font-bold mb-3 text-gray-900">No Orders Yet</h3>
              <p className="text-gray-600 mb-6">Start shopping and your orders will appear here. Track deliveries, manage returns, and more!</p>
              <button
                onClick={onClose}
                className="bg-gradient-to-r from-blue-500 to-purple-600 hover:from-blue-600 hover:to-purple-700 text-white font-semibold px-8 py-3 rounded-xl shadow-lg hover:shadow-xl transition-all"
              >
                Start Shopping
              </button>
            </div>
          </div>
        ) : (
          <>
            {/* Orders List - Amazon Style */}
            <div className="space-y-4">
              {orders.map(order => (
              <div key={order.id} className="border border-gray-300 rounded bg-white">
                {/* Amazon-style Order Header */}
                <div className="bg-gray-100 px-6 py-4 border-b border-gray-300">
                  <div className="grid grid-cols-1 md:grid-cols-4 gap-4 text-xs">
                    <div>
                      <div className="text-gray-600 uppercase mb-1">Order Placed</div>
                      <div className="font-normal">{new Date(order.createdAt).toLocaleDateString('en-US', { 
                        month: 'long', day: 'numeric', year: 'numeric' 
                      })}</div>
                    </div>
                    <div>
                      <div className="text-gray-600 uppercase mb-1">Total</div>
                      <div className="font-normal">${order.totalAmount.toFixed(2)}</div>
                    </div>
                    <div>
                      <div className="text-gray-600 uppercase mb-1">Ship To</div>
                      <div className="font-normal truncate">{order.shippingAddress.split(',')[0]}</div>
                    </div>
                    <div className="flex items-start justify-between">
                      <div>
                        <div className="text-gray-600 uppercase mb-1">Order #</div>
                        <div className="font-normal text-blue-700">{order.orderNumber}</div>
                      </div>
                      <button
                        onClick={() => setSelectedOrder(selectedOrder?.id === order.id ? null : order)}
                        className="text-xs text-blue-700 hover:text-orange-600 hover:underline font-normal"
                      >
                        {selectedOrder?.id === order.id ? 'Hide' : 'Order Details'}
                      </button>
                    </div>
                  </div>
                </div>

                {/* Order Content */}
                <div className="p-6">
                  {/* Status Banner */}
                  <div className={`mb-4 p-4 rounded-lg flex items-center gap-3 ${
                    order.status === 'DELIVERED' ? 'bg-green-50 border border-green-200' :
                    order.status === 'SHIPPED' || order.status === 'OUT_FOR_DELIVERY' ? 'bg-blue-50 border border-blue-200' :
                    'bg-yellow-50 border border-yellow-200'
                  }`}>
                    {getStatusIcon(order.status)}
                    <div>
                      <div className="font-semibold text-gray-900">{order.status}</div>
                      {order.delivery?.trackingNumber && (
                        <div className="text-sm text-gray-600">Tracking: {order.delivery.trackingNumber}</div>
                      )}
                    </div>
                  </div>

                {/* Order Details Expandable */}
                {selectedOrder?.id === order.id && (
                  <>
                  {/* Product Items - Amazon Style */}
                  <div className="space-y-6 mb-8">
                    {order.items.map((item, idx) => (
                      <div key={idx} className="flex gap-6">
                        <img
                          src={item.product.imageUrl}
                          alt={item.product.title}
                          className="w-36 h-36 object-cover rounded border border-gray-300"
                          onError={(e) => {
                            (e.target as HTMLImageElement).src = `https://placehold.co/200x200/e5e7eb/6b7280?text=${item.product.brand}`;
                          }}
                        />
                        <div className="flex-1">
                          <h3 className="text-blue-700 hover:text-orange-600 hover:underline cursor-pointer mb-2 text-base">
                            {item.product.title}
                          </h3>
                          <div className="text-sm text-gray-700 space-y-1 mb-3">
                            <div className="font-semibold text-lg text-gray-900">${item.priceAtTime.toFixed(2)}</div>
                            <div className="text-gray-600">Quantity: {item.quantity}</div>
                            <div className="text-gray-600">Brand: {item.product.brand}</div>
                          </div>
                          
                          {/* Amazon-style action buttons */}
                          <div className="flex gap-3">
                            <button className="px-6 py-2 bg-yellow-400 hover:bg-yellow-500 text-sm rounded-lg font-medium shadow-sm">
                              Buy it again
                            </button>
                            <button className="px-6 py-2 border border-gray-300 hover:bg-gray-50 text-sm rounded-lg shadow-sm">
                              View your item
                            </button>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                  <div className="mt-8 pt-6 border-t border-gray-300">
                    <div className="grid md:grid-cols-2 gap-8 text-sm">
                      {/* Shipping Address */}
                      <div>
                        <h4 className="font-semibold text-gray-900 mb-2">Shipping Address</h4>
                        <div className="text-gray-700">
                          <p>{order.shippingAddress}</p>
                        </div>
                      </div>

                      {/* Payment Method */}
                      <div>
                        <h4 className="font-semibold text-gray-900 mb-2">Payment Method</h4>
                        <div className="text-gray-700">
                          <p>Credit Card ending in ****1234</p>
                        </div>
                      </div>

                      {/* Order Summary */}
                      <div>
                        <h4 className="font-semibold text-gray-900 mb-2">Order Summary</h4>
                        <div className="space-y-1">
                          <div className="flex justify-between">
                            <span>Item(s) Subtotal:</span>
                            <span>${order.totalAmount.toFixed(2)}</span>
                          </div>
                          <div className="flex justify-between">
                            <span>Shipping & Handling:</span>
                            <span>$0.00</span>
                          </div>
                          <div className="flex justify-between pt-2 border-t border-gray-300 font-semibold text-base">
                            <span>Grand Total:</span>
                            <span className="text-orange-700">${order.totalAmount.toFixed(2)}</span>
                          </div>
                        </div>
                      </div>
                    </div>

                    {/* Refund Section */}
                    {canRequestRefund(order) && (
                      <div className="mt-6 p-5 bg-yellow-50 border border-yellow-300 rounded">
                        <div className="flex items-start gap-3">
                          <AlertCircle size={20} className="text-yellow-700 mt-0.5 flex-shrink-0" />
                          <div className="flex-1">
                            <h4 className="font-semibold text-gray-900 mb-2">Need to return this order?</h4>
                            <p className="text-sm text-gray-700 mb-3">
                              Our refund policy allows returns within 30 days of delivery. High-value orders may require manager approval.
                            </p>
                            <textarea
                              placeholder="Please tell us why you'd like a refund (e.g., 'Product damaged', 'Wrong item', 'Changed my mind')..."
                              value={refundReason}
                              onChange={(e) => setRefundReason(e.target.value)}
                              className="w-full border border-gray-300 focus:border-yellow-500 focus:ring-1 focus:ring-yellow-500 outline-none rounded px-3 py-2 mb-3 h-24 text-sm"
                            />
                            <button
                              onClick={() => requestRefund(order.id)}
                              disabled={isRequestingRefund || !refundReason.trim()}
                              className="px-6 py-2 bg-yellow-400 hover:bg-yellow-500 text-sm rounded-lg font-medium shadow-sm disabled:opacity-50 disabled:cursor-not-allowed"
                            >
                              {isRequestingRefund ? (
                                <span className="flex items-center gap-2">
                                  <RefreshCw size={16} className="animate-spin" />
                                  Processing...
                                </span>
                              ) : (
                                'Submit Refund Request'
                              )}
                            </button>
                            {refundMessage && (
                              <div
                                className={`mt-3 rounded border p-3 text-sm ${
                                  refundStatus === 'success'
                                    ? 'border-green-300 bg-green-100 text-green-800'
                                    : refundStatus === 'warning'
                                      ? 'border-yellow-300 bg-yellow-100 text-yellow-800'
                                      : 'border-red-300 bg-red-100 text-red-800'
                                }`}
                              >
                                <div className="whitespace-pre-line">{refundMessage}</div>
                              </div>
                            )}
                          </div>
                        </div>
                      </div>
                    )}

                    {/* Existing Refunds */}
                    {order.refunds && order.refunds.length > 0 && (
                      <div className="mt-6">
                        <h4 className="font-semibold text-gray-900 mb-4 flex items-center gap-2">
                          <DollarSign size={18} />
                          Refund History
                        </h4>
                        <div className="space-y-3">
                          {order.refunds.map((refund, idx) => (
                            <div key={idx} className="bg-white border-2 rounded-lg p-4">
                              <div className="flex justify-between items-start">
                                <div className="flex-1">
                                  <div className="flex items-center gap-3 mb-2">
                                    <span className="text-2xl font-bold text-green-700">${refund.amount.toFixed(2)}</span>
                                    <div className={`px-3 py-1 rounded-full text-xs font-semibold ${
                                      refund.status === 'APPROVED' ? 'bg-green-100 text-green-800' :
                                      refund.status === 'DENIED' ? 'bg-red-100 text-red-800' :
                                      refund.status === 'PENDING_APPROVAL' ? 'bg-yellow-100 text-yellow-800' :
                                      'bg-blue-100 text-blue-800'
                                    }`}>
                                      {refund.status.replace('_', ' ')}
                                    </div>
                                  </div>
                                  <div className="text-sm text-gray-600">
                                    <span className="font-medium">Reason:</span> {refund.reason}
                                  </div>
                                </div>
                                {refund.status === 'APPROVED' && (
                                  <CheckCircle className="text-green-500" size={24} />
                                )}
                                {refund.status === 'DENIED' && (
                                  <XCircle className="text-red-500" size={24} />
                                )}
                                {refund.status === 'PENDING_APPROVAL' && (
                                  <Clock className="text-yellow-500" size={24} />
                                )}
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                  </>
                )}
                </div>
              </div>
            ))}
            </div>
          </>
        )}
      </div>
    </div>
  );
};

