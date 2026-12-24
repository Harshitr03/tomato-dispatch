type Dish = [name: string, description: string, isVeg: boolean, rupees: number];

export interface DemoRestaurant {
  id: string;
  name: string;
  lat: number;
  lng: number;
  menu: Dish[];
}

export const DEMO_RESTAURANTS: DemoRestaurant[] = [
  {
    id: '11111111-1111-4111-8111-111111111111',
    name: 'Cubbon Tandoor',
    lat: 12.9716,
    lng: 77.5946,
    menu: [
      ['Paneer Tikka', 'Charred cottage cheese, mint chutney', true, 249.5],
      ['Tandoori Chicken', 'Half bird, overnight yoghurt marinade', false, 329],
      ['Dal Makhani', 'Black lentils simmered until morning', true, 219],
      ['Butter Chicken', 'Tomato and fenugreek gravy', false, 349],
      ['Garlic Naan', 'Blistered, with ghee', true, 69],
      ['Gulab Jamun', 'Two, warm, in cardamom syrup', true, 89],
    ],
  },
  {
    id: '22222222-2222-4222-8222-222222222222',
    name: 'Basavanagudi Tiffin Room',
    lat: 12.9436,
    lng: 77.5738,
    menu: [
      ['Benne Masala Dosa', 'Crisp, white butter, potato palya', true, 95],
      ['Idli Vada', 'Two idlis, one vada, sambar', true, 75],
      ['Khara Bath', 'Semolina with cashew and curry leaf', true, 60],
      ['Kesari Bath', 'Saffron semolina, raisins, ghee', true, 60],
      ['Filter Coffee', 'Strong, in a sealed flask', true, 35],
    ],
  },
  {
    id: '33333333-3333-4333-8333-333333333333',
    name: 'Shivajinagar Biryani House',
    lat: 12.9857,
    lng: 77.6057,
    menu: [
      ['Mutton Biryani', 'Short-grain rice, slow-cooked mutton', false, 320],
      ['Chicken Biryani', 'Two pieces, boiled egg, raita', false, 240],
      ['Vegetable Biryani', 'Beans, carrot, fried onion', true, 190],
      ['Seekh Kebab', 'Four skewers off the coals', false, 210],
      ['Phirni', 'Set rice pudding, pistachio', true, 80],
    ],
  },
  {
    id: '44444444-4444-4444-8444-444444444444',
    name: 'Indiranagar Coast',
    lat: 12.9719,
    lng: 77.6412,
    menu: [
      ['Mangalorean Fish Curry', 'Seer fish, coconut, kokum', false, 380],
      ['Prawn Ghee Roast', 'Red chilli and jaggery', false, 420],
      ['Neer Dosa', 'Four lacy rice crepes', true, 110],
      ['Mushroom Sukka', 'Dry-roasted coconut masala', true, 230],
      ['Solkadhi', 'Chilled kokum and coconut milk', true, 70],
    ],
  },
];
