const rupees = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 0 });
const exactRupees = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' });
const dateTime = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

export const formatRupees = (amount: number) =>
  Number.isInteger(amount) ? rupees.format(amount) : exactRupees.format(amount);
export const formatTime = (iso: string) => dateTime.format(new Date(iso));
export const formatDistance = (metres: number) =>
  metres < 950 ? `${Math.max(50, Math.round(metres / 50) * 50)} m` : `${(metres / 1000).toFixed(1)} km`;
