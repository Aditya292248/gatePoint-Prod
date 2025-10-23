import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

async function listOrders() {
  try {
    const orders = await prisma.order.findMany({
      include: {
        customer: true,
        items: {
          include: { product: true },
        },
        delivery: true,
      },
      orderBy: { createdAt: 'desc' },
    });

    if (orders.length === 0) {
      console.log('No orders found in database');
      return;
    }

    console.log(`\n📦 Found ${orders.length} order(s):\n`);

    orders.forEach((order, index) => {
      console.log(`${index + 1}. Order Number: ${order.orderNumber}`);
      console.log(`   Status: ${order.status}`);
      console.log(`   Customer: ${order.customer.email}`);
      console.log(`   Total: $${order.totalAmount.toFixed(2)}`);
      console.log(`   Items: ${order.items.length}`);
      console.log(`   Created: ${order.createdAt.toLocaleDateString()}`);
      if (order.deliveredAt) {
        console.log(`   Delivered: ${order.deliveredAt.toLocaleDateString()}`);
      }
      if (order.delivery) {
        console.log(`   Tracking: ${order.delivery.trackingNumber}`);
        console.log(`   Delivery Status: ${order.delivery.status}`);
      }
      console.log('');
    });

    console.log('To mark an order as delivered, run:');
    console.log(`tsx scripts/mark-delivered.ts ${orders[0].orderNumber}`);
  } catch (error) {
    console.error('❌ Error:', error);
  } finally {
    await prisma.$disconnect();
  }
}

listOrders();

