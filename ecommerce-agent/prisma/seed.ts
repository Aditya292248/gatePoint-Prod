import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

async function main() {
  console.log('🌱 Seeding database...');

  // Create sample products
  const products = [
    { id: 1, title: "NovaSound Wireless Earbuds Pro", brand: "NovaSound", price: 49.99, originalPrice: 79.99, rating: 4.5, reviews: 12847, imageUrl: "/img/earpods1.jpg", category: "Electronics", prime: true, description: "Premium wireless earbuds with noise cancellation.", stock: 150 },
    { id: 2, title: "SleekFit Men's Athletic Running Shoes", brand: "SleekFit", price: 39.99, originalPrice: 69.99, rating: 4.3, reviews: 8934, imageUrl: "/img/shoes1.jpg", category: "Fashion", prime: true, description: "Lightweight running shoes with breathable mesh.", stock: 200 },
    { id: 3, title: "The Midnight Library - Hardcover", brand: "Penguin Books", price: 16.99, originalPrice: 28.00, rating: 4.7, reviews: 45672, imageUrl: "/img/book1.jpg", category: "Books", prime: true, description: "A novel about life's infinite possibilities.", stock: 500 },
    { id: 4, title: "TechGear Mechanical Gaming Keyboard RGB", brand: "TechGear", price: 89.99, originalPrice: 139.99, rating: 4.6, reviews: 6543, imageUrl: "/img/keyboard1.jpg", category: "Electronics", prime: true, description: "Professional gaming keyboard with Cherry MX switches.", stock: 75 },
    { id: 5, title: "Cozy Home Throw Blanket", brand: "Cozy Home", price: 24.99, originalPrice: 44.99, rating: 4.8, reviews: 18234, imageUrl: "/img/blanket1.jpg", category: "Home", prime: true, description: "Ultra soft fleece blanket 50x60 inches.", stock: 300 },
    { id: 6, title: "SmartWatch Pro X", brand: "SmartWatch", price: 129.99, originalPrice: 199.99, rating: 4.4, reviews: 9876, imageUrl: "/img/watch1.jpg", category: "Electronics", prime: true, description: "Fitness tracker with heart rate monitor.", stock: 120 },
    { id: 7, title: "Premium Stainless Steel Water Bottle", brand: "HydroFlow", price: 29.99, originalPrice: 49.99, rating: 4.7, reviews: 15432, imageUrl: "/img/bottle1.jpg", category: "Home", prime: true, description: "32oz insulated water bottle.", stock: 250 },
    { id: 8, title: "Women's Casual Summer Dress", brand: "StyleCo", price: 34.99, originalPrice: 59.99, rating: 4.5, reviews: 7234, imageUrl: "/img/dress1.jpg", category: "Fashion", prime: true, description: "Floral print sundress.", stock: 180 },
    { id: 9, title: "Building Blocks Creative Set", brand: "BlockMaster", price: 44.99, originalPrice: 69.99, rating: 4.9, reviews: 23456, imageUrl: "/img/toys1.jpg", category: "Toys", prime: true, description: "1000 pieces for kids ages 6+.", stock: 90 },
    { id: 10, title: "Professional Chef Knife Set", brand: "ChefPro", price: 79.99, originalPrice: 149.99, rating: 4.6, reviews: 5678, imageUrl: "/img/knife1.jpg", category: "Home", prime: true, description: "15 piece stainless steel set.", stock: 60 },
    { id: 11, title: "4K Webcam with Microphone", brand: "VisionTech", price: 59.99, originalPrice: 99.99, rating: 4.4, reviews: 4321, imageUrl: "/img/webcam1.jpg", category: "Electronics", prime: true, description: "HD video calling camera.", stock: 110 },
    { id: 12, title: "Yoga Mat Premium Extra Thick", brand: "ZenFit", price: 34.99, originalPrice: 54.99, rating: 4.7, reviews: 11234, imageUrl: "/img/yogamat1.jpg", category: "Sports", prime: true, description: "Non-slip exercise mat.", stock: 200 },
    { id: 13, title: "Wireless Mouse Ergonomic", brand: "ComfortTech", price: 24.99, originalPrice: 39.99, rating: 4.5, reviews: 8765, imageUrl: "/img/mouse1.jpg", category: "Electronics", prime: true, description: "Rechargeable silent click.", stock: 300 },
    { id: 14, title: "Scented Candles Gift Set", brand: "SereneScents", price: 29.99, originalPrice: 49.99, rating: 4.8, reviews: 14567, imageUrl: "/img/candles1.jpg", category: "Home", prime: true, description: "8 pack aromatherapy candles.", stock: 150 },
    { id: 15, title: "Men's Casual Button Down Shirt", brand: "UrbanStyle", price: 27.99, originalPrice: 49.99, rating: 4.3, reviews: 6543, imageUrl: "/img/shirt1.jpg", category: "Fashion", prime: true, description: "Cotton slim fit.", stock: 220 },
    { id: 16, title: "LED Desk Lamp with Wireless Charger", brand: "BrightLife", price: 39.99, originalPrice: 69.99, rating: 4.6, reviews: 7890, imageUrl: "/img/lamp1.jpg", category: "Home", prime: true, description: "Adjustable brightness.", stock: 140 },
    { id: 17, title: "Portable Bluetooth Speaker", brand: "SoundWave", price: 44.99, originalPrice: 79.99, rating: 4.7, reviews: 10234, imageUrl: "/img/speaker1.jpg", category: "Electronics", prime: true, description: "Waterproof outdoor speaker.", stock: 170 },
    { id: 18, title: "Mystery Novel Collection", brand: "PageTurner Books", price: 34.99, originalPrice: 59.99, rating: 4.8, reviews: 19876, imageUrl: "/img/book2.jpg", category: "Books", prime: true, description: "Bestselling thriller series (3 Books).", stock: 400 },
    { id: 19, title: "Kids Educational Robot Toy", brand: "BrainyBot", price: 69.99, originalPrice: 99.99, rating: 4.6, reviews: 5432, imageUrl: "/img/toys2.jpg", category: "Toys", prime: true, description: "STEM learning coding robot.", stock: 80 },
    { id: 20, title: "Wireless Charging Pad", brand: "PowerLink", price: 19.99, originalPrice: 34.99, rating: 4.4, reviews: 9123, imageUrl: "/img/charger1.jpg", category: "Electronics", prime: true, description: "Fast charge for iPhone & Samsung.", stock: 350 },
    { id: 21, title: "Backpack Laptop Bag", brand: "TravelEase", price: 49.99, originalPrice: 79.99, rating: 4.7, reviews: 13456, imageUrl: "/img/backpack1.jpg", category: "Fashion", prime: true, description: "Water resistant business travel backpack.", stock: 130 },
    { id: 22, title: "Air Fryer XL", brand: "CrispyCook", price: 89.99, originalPrice: 139.99, rating: 4.8, reviews: 28945, imageUrl: "/img/airfryer1.jpg", category: "Home", prime: true, description: "6 quart digital hot air fryer.", stock: 95 },
    { id: 23, title: "Gaming Headset with Microphone", brand: "ProGamer", price: 54.99, originalPrice: 89.99, rating: 4.5, reviews: 7654, imageUrl: "/img/headset1.jpg", category: "Electronics", prime: true, description: "7.1 surround sound PC headset.", stock: 125 },
    { id: 24, title: "Wooden Puzzle Set for Toddlers", brand: "KidJoy", price: 19.99, originalPrice: 34.99, rating: 4.9, reviews: 16789, imageUrl: "/img/toys3.jpg", category: "Toys", prime: true, description: "Educational shape sorting toy.", stock: 280 },
    { id: 25, title: "MacBook Pro 16-inch", brand: "Apple", price: 2499.99, originalPrice: 2799.99, rating: 4.9, reviews: 34567, imageUrl: "/img/laptop1.jpg", category: "Electronics", prime: true, description: "M3 chip, 16GB RAM, 512GB SSD.", stock: 25 },
    { id: 26, title: "Dell XPS 15", brand: "Dell", price: 1799.99, originalPrice: 2199.99, rating: 4.7, reviews: 23456, imageUrl: "/img/laptop2.jpg", category: "Electronics", prime: true, description: "Intel i7, 16GB RAM, 1TB SSD.", stock: 35 },
    { id: 27, title: "Sony WH-1000XM5", brand: "Sony", price: 349.99, originalPrice: 399.99, rating: 4.8, reviews: 45678, imageUrl: "/img/earpods2.jpg", category: "Electronics", prime: true, description: "Premium noise cancelling headphones.", stock: 85 },
    { id: 28, title: "Nike Air Max 270", brand: "Nike", price: 149.99, originalPrice: 180.00, rating: 4.6, reviews: 67890, imageUrl: "/img/shoes2.jpg", category: "Fashion", prime: true, description: "Men's running shoes.", stock: 160 }
  ];

  console.log('📦 Creating products...');
  for (const product of products) {
    await prisma.product.upsert({
      where: { id: product.id },
      update: product,
      create: product,
    });
  }
  console.log(`✅ Created ${products.length} products`);

  // Create a demo customer
  const customer = await prisma.customer.upsert({
    where: { email: 'demo@shopzone.com' },
    update: {
      name: 'Demo Customer',
      phone: '+1-555-0123',
    },
    create: {
      email: 'demo@shopzone.com',
      name: 'Demo Customer',
      phone: '+1-555-0123',
    },
  });
  console.log(`✅ Created demo customer: ${customer.email}`);

  console.log('🎉 Database seeded successfully!');
}

main()
  .catch((e) => {
    console.error('❌ Seeding failed:', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });

