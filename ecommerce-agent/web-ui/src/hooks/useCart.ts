import { useState, useCallback, useEffect } from 'react';
import { Product, CartItem } from '../types';
import { api } from '../services/api';

export function useCart() {
  const [cart, setCart] = useState<CartItem[]>([]);

  // Load cart from backend on mount
  useEffect(() => {
    loadCart();
  }, []);

  const loadCart = async () => {
    try {
      const backendCart = await api.getCart();
      setCart(backendCart);
    } catch (error) {
      console.error('Failed to load cart:', error);
    }
  };

  const addToCart = useCallback(async (product: Product) => {
    try {
      const result = await api.addToCart(product.id, 1);
      setCart(result.cart);
    } catch (error) {
      console.error('Failed to add to cart:', error);
    }
  }, []);

  const updateQuantity = useCallback(async (productId: number, quantity: number) => {
    if (quantity < 1) return;
    try {
      const result = await api.updateCartItem(productId, quantity);
      setCart(result.cart);
    } catch (error) {
      console.error('Failed to update cart:', error);
    }
  }, []);

  const removeItem = useCallback(async (productId: number) => {
    try {
      const result = await api.removeFromCart(productId);
      setCart(result.cart);
    } catch (error) {
      console.error('Failed to remove from cart:', error);
    }
  }, []);

  const cartCount = cart.reduce((sum, item) => sum + item.quantity, 0);

  return { cart, addToCart, updateQuantity, removeItem, cartCount };
}

