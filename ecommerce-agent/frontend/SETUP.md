# 🛍️ ShopZone Setup Guide

## Quick Start

### Step 1: Install Dependencies
```bash
cd ecommerce-agent/frontend
npm install
```

### Step 2: Add Product Images

You need to add 28 product images to `public/img/` directory.

**Option 1: Use Placeholder Images (Quick Test)**

Create the img directory and use placeholder images:
```bash
mkdir public/img
```

Then download placeholder images from https://placehold.co/ or https://picsum.photos/

**Option 2: Use Real Product Images**

Download product images and place them in `public/img/` with these exact names:

Required files:
- earpods1.jpg, earpods2.jpg
- laptop1.jpg, laptop2.jpg
- shoes1.jpg, shoes2.jpg
- book1.jpg, book2.jpg
- keyboard1.jpg
- watch1.jpg
- blanket1.jpg
- bottle1.jpg
- dress1.jpg
- toys1.jpg, toys2.jpg, toys3.jpg
- knife1.jpg
- webcam1.jpg
- yogamat1.jpg
- mouse1.jpg
- candles1.jpg
- shirt1.jpg
- lamp1.jpg
- speaker1.jpg
- charger1.jpg
- backpack1.jpg
- airfryer1.jpg
- headset1.jpg

### Step 3: Run Development Server

```bash
npm run dev
```

Open http://localhost:5173 in your browser!

## 🎯 Features to Test

1. **Search**: Try searching for "laptop", "headphones", "toys"
2. **Categories**: Click on Electronics, Fashion, etc.
3. **Product Details**: Click any product to see details
4. **Add to Cart**: Add items and view cart
5. **AI Assistant**: Click the chat button to ask questions like:
   - "Show me laptops"
   - "What's the cheapest product?"
   - "Recommend something"
   - "I need headphones"

## 🐛 Troubleshooting

**Images not showing?**
- Make sure images are in `public/img/` directory
- Check that filenames match exactly (case-sensitive)
- Use `.jpg` extension

**Build errors?**
- Run `npm install` again
- Delete `node_modules` and reinstall
- Check Node.js version (needs 16+)

**Port 5173 already in use?**
- Change port in `vite.config.ts`
- Or kill the process using that port

## 📚 Next Steps

1. Add real product images
2. Connect to backend API
3. Implement real authentication
4. Add payment processing
5. Deploy to production

Enjoy building! 🎉

