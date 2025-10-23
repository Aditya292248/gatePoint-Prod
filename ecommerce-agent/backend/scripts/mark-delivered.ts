import { PrismaClient, OrderStatus, Prisma } from "@prisma/client";

const { DeliveryStatus } = Prisma;

const prisma = new PrismaClient();

async function markOrderDelivered(orderNumber: string) {
  try {
    // Find the order
    const order = await prisma.order.findUnique({
      where: { orderNumber },
      include: { delivery: true },
    });

    if (!order) {
      console.error(`❌ Order ${orderNumber} not found`);
      return;
    }

    console.log(`📦 Found order ${orderNumber}`);
    console.log(`   Current status: ${order.status}`);
    console.log(`   Total: $${order.totalAmount}`);

    // Update order status
    await prisma.order.update({
      where: { id: order.id },
      data: {
        status: OrderStatus.DELIVERED,
        deliveredAt: new Date(),
      },
    });

    // Update or create delivery record
    if (order.delivery) {
      await prisma.delivery.update({
        where: { id: order.delivery.id },
        data: {
          status: DeliveryStatus.DELIVERED,
          deliveredAt: new Date(),
        },
      });
    } else {
      await prisma.delivery.create({
        data: {
          orderId: order.id,
          trackingNumber: `TRACK-${Date.now()}`,
          carrier: 'UPS',
          status: DeliveryStatus.DELIVERED,
          estimatedDelivery: new Date(),
          deliveredAt: new Date(),
        },
      });
    }

    console.log(`✅ Order ${orderNumber} marked as DELIVERED`);
    console.log(`   Delivered at: ${new Date().toLocaleString()}`);
  } catch (error) {
    console.error('❌ Error:', error);
  } finally {
    await prisma.$disconnect();
  }
}

// Get order number from command line
const orderNumber = process.argv[2];

if (!orderNumber) {
  console.log('Usage: tsx scripts/mark-delivered.ts ORD-XXXXXXXX');
  console.log('Example: tsx scripts/mark-delivered.ts ORD-1FD9526B');
  process.exit(1);
}

markOrderDelivered(orderNumber);

