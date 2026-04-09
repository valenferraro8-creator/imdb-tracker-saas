import UserTopTiers, { type UserTopTierItem } from "./UserTopTiers";

const mockTopTiers: UserTopTierItem[] = [
  {
    id: "tt0111161",
    title: "The Shawshank Redemption",
    year: 1994,
    posterUrl: "https://image.tmdb.org/t/p/w780/q6y0Go1tsGEsmtFryDOJo3dEmqu.jpg",
    reason: "La historia de resiliencia está contada con una sensibilidad perfecta y nunca pierde fuerza.",
  },
  {
    id: "tt0068646",
    title: "The Godfather",
    year: 1972,
    posterUrl: "https://image.tmdb.org/t/p/w780/3bhkrj58Vtu7enYsRolD1fZdja1.jpg",
    reason: "Tiene actuaciones memorables, ritmo impecable y una atmósfera única de principio a fin.",
  },
  {
    id: "tt0468569",
    title: "The Dark Knight",
    year: 2008,
    posterUrl: "https://image.tmdb.org/t/p/w780/qJ2tW6WMUDux911r6m7haRef0WH.jpg",
    reason: "Logra un equilibrio raro entre entretenimiento masivo, tensión y un villano inolvidable.",
  },
  {
    id: "tt0903747",
    title: "Breaking Bad",
    year: 2008,
    posterUrl: "https://image.tmdb.org/t/p/w780/ztkUQFLlC19CCMYHW9o1zWhJRNq.jpg",
    reason: "La evolución de sus personajes es brutal; cada temporada sube la vara sin romper coherencia.",
  },
  {
    id: "tt0108052",
    title: "Schindler's List",
    year: 1993,
    posterUrl: "https://image.tmdb.org/t/p/w780/sF1U4EUQS8YHUYjNl3pMGNIQyr0.jpg",
    reason: "Es una experiencia emocional fuerte y necesaria, con una dirección y fotografía magistrales.",
  },
];

export default function UserTopTiersDemo() {
  return <UserTopTiers items={mockTopTiers} locale="es" />;
}

