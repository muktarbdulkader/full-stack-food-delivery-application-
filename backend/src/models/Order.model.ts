import mongoose, { Document, Schema } from 'mongoose';

export type ItemPrepStatus = 'pending' | 'accepted' | 'preparing' | 'ready';
export type ItemServingStatus = 'pending' | 'ready' | 'served';

export interface IOrderItem {
  food: mongoose.Types.ObjectId;
  quantity: number;
  price: number;
  selectedPortion?: string;
  selectedExtras?: { name: string; price: number }[];
  instructions?: string;
  station?: string;
  isKitchenReady?: boolean;
  prepStatus?: ItemPrepStatus;
  servingStatus?: ItemServingStatus;
}

export interface ILocation {
  address: string;
  city: string;
  zipCode?: string;
  country: string;
  lat?: number;
  lng?: number;
}

export interface IPaymentEntry {
  amount: number;
  method: 'cash' | 'card' | 'mpesa' | 'telebirr' | 'cbebirr';
  transactionId?: string;
  reference?: string;
  paidAt: Date;
  collectedBy?: mongoose.Types.ObjectId;
  status: 'paid' | 'failed';
}

export interface IRefundEntry {
  amount: number;
  reason: string;
  method: string;
  status: 'pending' | 'completed' | 'failed' | 'manual_recorded';
  providerStatus?: string;
  refundedBy?: mongoose.Types.ObjectId;
  refundedAt: Date;
  reference?: string;
}

export interface IPayment {
  method: 'cash' | 'card' | 'mpesa' | 'telebirr' | 'cbebirr';
  status: 'unpaid' | 'pending' | 'partially_paid' | 'paid' | 'failed' | 'refunded';
  paidAmount?: number;
  balanceDue?: number;
  transactionId?: string;
  paidAt?: Date;
  confirmedBy?: mongoose.Types.ObjectId;
  payments?: IPaymentEntry[];
  refunds?: IRefundEntry[];
}

export interface IDeliveryTracking {
  assignedDriver?: string;
  driverPhone?: string;
  currentLocation?: { lat: number; lng: number };
  estimatedArrival?: Date;
  deliveredAt?: Date;
}

export type OrderStatus =
  | 'pending'
  | 'confirmed'
  | 'preparing'
  | 'ready'
  | 'served'
  | 'out_for_delivery'
  | 'delivered'
  | 'cancelled';

export interface IOrder extends Document {
  _id: mongoose.Types.ObjectId;
  orderNumber?: string;
  orderType: 'delivery' | 'dine_in' | 'takeaway';
  organizationId?: mongoose.Types.ObjectId;
  branchId?: mongoose.Types.ObjectId;
  user?: mongoose.Types.ObjectId;
  createdByStaff?: mongoose.Types.ObjectId;
  tableId?: mongoose.Types.ObjectId;
  tableNumber?: string;
  tableSessionId?: mongoose.Types.ObjectId;
  guestSessionId?: mongoose.Types.ObjectId;
  items: IOrderItem[];
  subtotal?: number;
  tax?: number;
  serviceCharge?: number;
  discount?: number;
  totalAmount: number;
  status: OrderStatus;
  kitchenStatus?: 'pending' | 'accepted' | 'preparing' | 'ready';
  servingStatus?: 'pending' | 'ready_to_serve' | 'served';
  deliveryStatus?:
    | 'none'
    | 'pending_assignment'
    | 'assigned'
    | 'picked_up'
    | 'on_the_way'
    | 'delivered'
    | 'failed'
    | 'cancelled';
  priority?: 'normal' | 'rush' | 'vip';
  deliveryAddress?: string;
  location?: ILocation;
  payment: IPayment;
  phone?: string;
  notes?: string;
  estimatedDelivery?: Date;
  preparationStartedAt?: Date;
  readyAt?: Date;
  servedAt?: Date;
  tracking?: IDeliveryTracking;
  statusHistory?: { status: string; timestamp: Date; note?: string }[];
  createdAt: Date;
  updatedAt: Date;
}

const orderItemSchema = new Schema<IOrderItem>(
  {
    food: { type: Schema.Types.ObjectId, ref: 'Food', required: true },
    quantity: { type: Number, required: true, min: 1 },
    price: { type: Number, required: true },
    selectedPortion: { type: String },
    selectedExtras: [
      {
        name: { type: String, required: true },
        price: { type: Number, required: true },
      },
    ],
    instructions: { type: String, default: '' },
    station: { type: String, default: 'Main Kitchen' },
    isKitchenReady: { type: Boolean, default: false },
    prepStatus: {
      type: String,
      enum: ['pending', 'accepted', 'preparing', 'ready'],
      default: 'pending',
    },
    servingStatus: {
      type: String,
      enum: ['pending', 'ready', 'served'],
      default: 'pending',
    },
  },
  { _id: false }
);

const locationSchema = new Schema<ILocation>(
  {
    address: { type: String, default: '' },
    city: { type: String, default: 'Addis Ababa' },
    zipCode: { type: String, default: '' },
    country: { type: String, default: 'Ethiopia' },
    lat: { type: Number },
    lng: { type: Number },
  },
  { _id: false }
);

const paymentEntrySchema = new Schema<IPaymentEntry>(
  {
    amount: { type: Number, required: true, min: 0 },
    method: {
      type: String,
      enum: ['cash', 'card', 'mpesa', 'telebirr', 'cbebirr'],
      required: true,
    },
    transactionId: { type: String },
    reference: { type: String },
    paidAt: { type: Date, default: Date.now },
    collectedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    status: { type: String, enum: ['paid', 'failed'], default: 'paid' },
  },
  { _id: false }
);

const refundEntrySchema = new Schema<IRefundEntry>(
  {
    amount: { type: Number, required: true, min: 0 },
    reason: { type: String, required: true },
    method: { type: String, required: true },
    status: {
      type: String,
      enum: ['pending', 'completed', 'failed', 'manual_recorded'],
      default: 'completed',
    },
    providerStatus: { type: String },
    refundedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    refundedAt: { type: Date, default: Date.now },
    reference: { type: String },
  },
  { _id: false }
);

const paymentSchema = new Schema<IPayment>(
  {
    method: {
      type: String,
      enum: ['cash', 'card', 'mpesa', 'telebirr', 'cbebirr'],
      default: 'cash',
    },
    status: {
      type: String,
      enum: ['unpaid', 'pending', 'partially_paid', 'paid', 'failed', 'refunded'],
      default: 'unpaid',
    },
    paidAmount: { type: Number, default: 0 },
    balanceDue: { type: Number },
    transactionId: { type: String, index: true, sparse: true },
    paidAt: { type: Date },
    confirmedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    payments: { type: [paymentEntrySchema], default: [] },
    refunds: { type: [refundEntrySchema], default: [] },
  },
  { _id: false }
);

const deliveryTrackingSchema = new Schema<IDeliveryTracking>(
  {
    assignedDriver: { type: String },
    driverPhone: { type: String },
    currentLocation: {
      lat: { type: Number },
      lng: { type: Number },
    },
    estimatedArrival: { type: Date },
    deliveredAt: { type: Date },
  },
  { _id: false }
);

const orderSchema = new Schema<IOrder>(
  {
    orderNumber: {
      type: String,
      index: true,
    },
    orderType: {
      type: String,
      enum: ['delivery', 'dine_in', 'takeaway'],
      default: 'delivery',
      index: true,
    },
    organizationId: {
      type: Schema.Types.ObjectId,
      ref: 'Organization',
      index: true,
    },
    branchId: {
      type: Schema.Types.ObjectId,
      ref: 'Branch',
      index: true,
    },
    user: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      index: true,
    },
    createdByStaff: {
      type: Schema.Types.ObjectId,
      ref: 'User',
    },
    tableId: {
      type: Schema.Types.ObjectId,
      ref: 'RestaurantTable',
      index: true,
    },
    tableNumber: {
      type: String,
      index: true,
    },
    tableSessionId: {
      type: Schema.Types.ObjectId,
      ref: 'TableSession',
      index: true,
    },
    guestSessionId: {
      type: Schema.Types.ObjectId,
      ref: 'GuestSession',
      index: true,
    },
    items: {
      type: [orderItemSchema],
      required: true,
    },
    subtotal: {
      type: Number,
      default: 0,
    },
    tax: {
      type: Number,
      default: 0,
    },
    serviceCharge: {
      type: Number,
      default: 0,
    },
    discount: {
      type: Number,
      default: 0,
    },
    totalAmount: {
      type: Number,
      required: true,
      min: 0,
    },
    status: {
      type: String,
      enum: [
        'pending',
        'confirmed',
        'preparing',
        'ready',
        'served',
        'out_for_delivery',
        'delivered',
        'cancelled',
      ],
      default: 'pending',
      index: true,
    },
    kitchenStatus: {
      type: String,
      enum: ['pending', 'accepted', 'preparing', 'ready'],
      default: 'pending',
    },
    servingStatus: {
      type: String,
      enum: ['pending', 'ready_to_serve', 'served'],
      default: 'pending',
    },
    deliveryStatus: {
      type: String,
      enum: [
        'none',
        'pending_assignment',
        'assigned',
        'picked_up',
        'on_the_way',
        'delivered',
        'failed',
        'cancelled',
      ],
      default: 'none',
    },
    priority: {
      type: String,
      enum: ['normal', 'rush', 'vip'],
      default: 'normal',
    },
    deliveryAddress: {
      type: String,
      default: '',
    },
    location: locationSchema,
    payment: {
      type: paymentSchema,
      default: () => ({ method: 'cash', status: 'unpaid', paidAmount: 0 }),
    },
    phone: {
      type: String,
      default: '',
    },
    notes: {
      type: String,
      default: '',
    },
    estimatedDelivery: {
      type: Date,
    },
    preparationStartedAt: {
      type: Date,
    },
    readyAt: {
      type: Date,
    },
    servedAt: {
      type: Date,
    },
    tracking: deliveryTrackingSchema,
    statusHistory: [
      {
        status: { type: String, required: true },
        timestamp: { type: Date, default: Date.now },
        note: { type: String },
      },
    ],
  },
  {
    timestamps: true,
  }
);

export const Order = mongoose.model<IOrder>('Order', orderSchema);
