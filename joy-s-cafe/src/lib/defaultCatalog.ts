import type {
  FoodCategory,
  GalleryImageEntry,
  LoyaltyReward,
  PublicCafeSettings,
  PublicInstagramCardSettings,
  PublicWifiInfo,
} from '../types';

export const DEFAULT_LOYALTY_REWARDS: LoyaltyReward[] = [
  {
    id: 'reward-cold-coffee',
    title: 'Free Cold Coffee',
    description: 'Redeem 50 loyalty points for a chilled cafe-style Cold Coffee on us.',
    pointsRequired: 50,
    discountAmount: 50,
    isActive: true,
  },
  {
    id: 'reward-bill-discount',
    title: '₹50 Off Your Bill',
    description: 'Redeem 100 loyalty points for an instant ₹50 off your order or redeem 1 pt = ₹1 at checkout.',
    pointsRequired: 100,
    discountAmount: 50,
    isActive: true,
  },
  {
    id: 'reward-burger-pizza',
    title: 'Free Burger / Pizza',
    description: 'Redeem 200 loyalty points for a freshly made Cafe Burger or Pizza on us.',
    pointsRequired: 200,
    discountAmount: 200,
    isActive: true,
  },
];

export const DEFAULT_WIFI_SETTINGS: PublicWifiInfo = {
  isEnabled: true,
  ssid: 'RAJ FOOD Guest Wi-Fi',
  password: '',
  securityType: 'WPA',
  qrVersion: 1,
};

export const DEFAULT_INSTAGRAM_CARD_SETTINGS: PublicInstagramCardSettings = {
  isEnabled: true,
  instagramUsername: '@rajfood',
  tagline: 'Good Food. Great Moments.',
  thankYouMessage:
    'Every meal is special because of people like you. Your next happy meal awaits!',
  locationText: 'VISIT AGAIN SOON!',
  logoUrl: '',
  backgroundUrls: [
    '/src/assets/images/hero_joys_cafe_1796896818326.jpg',
    '/src/assets/images/gallery_chai_snacks_spread_1796899270433.jpg',
    '/src/assets/images/showcase_snacks_dosa_1796896819338.jpg',
    '/src/assets/images/showcase_combo_meals_1796896818305.jpg',
    '/src/assets/images/showcase_rice_biryani_1796896819898.jpg',
    '/src/assets/images/showcase_beverages_1796896820746.jpg',
  ],
  enabledTemplates: ['burgundy-luxury', 'minimal-aesthetic', 'food-lover'],
};

export const LEGACY_GOOGLE_MAPS_URL =
  'https://www.google.co.in/maps/place/Joy%27s+Cafe/@28.5406295,77.1851131';

export const CANONICAL_GOOGLE_MAPS_STORAGE_URL =
  'https://www.google.com/maps/place/Joy%27s+Cafe/@28.5406295,77.1660587,15z/data=!3m6!1s0x390d1d0175a1c903:0xa6b8e4c1fa190772!8m2!3d28.5406295!4d77.1851131!16s%2Fg%2F11n43rnlqy';

export const DEFAULT_PUBLIC_SETTINGS: PublicCafeSettings = {
  cafeName: 'RAJ FOOD',
  logoUrl: '',
  heroImageUrl: '/src/assets/images/hero_joys_cafe_1796896818326.jpg',
  aboutImageUrl: '/src/assets/images/cafe_interior_atmosphere_1
