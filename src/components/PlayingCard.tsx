import type React from 'react';
import type { Card, Suit } from '../poker/deck';

interface SuitIconProps {
  suit: Suit;
  size?: number;
  className?: string;
}

/**
 * Custom high-contrast SVG suit silhouettes designed for immediate visual distinction
 * in a classic 2-color deck (especially separating sharp pointed Spades from wide
 * 3-lobed Clubs even at a glance or with reduced visual acuity).
 */
export const SuitIcon: React.FC<SuitIconProps> = ({ suit, size = 16, className = '' }) => {
  switch (suit) {
    case 'S':
      // Tall, sharply pointed spearhead/leaf with smooth convex sides (no side lobes)
      return (
        <svg
          width={size}
          height={size}
          viewBox="0 0 24 24"
          fill="currentColor"
          className={className}
          aria-hidden="true"
        >
          <path d="M12 1.2 C12 1.2 4.3 9.2 4.3 14.3 C4.3 17.5 6.8 19.3 9.3 18.6 C10.3 18.3 10.9 17.6 11.2 16.9 L10.2 22.8 L13.8 22.8 L12.8 16.9 C13.1 17.6 13.7 18.3 14.7 18.6 C17.2 19.3 19.7 17.5 19.7 14.3 C19.7 9.2 12 1.2 12 1.2 Z" />
        </svg>
      );
    case 'C':
      // Wide, unmistakable 3-circle trefoil clover with deep notches between lobes
      return (
        <svg
          width={size}
          height={size}
          viewBox="0 0 24 24"
          fill="currentColor"
          className={className}
          aria-hidden="true"
        >
          <circle cx="12" cy="6.2" r="4.6" />
          <circle cx="5.9" cy="13.7" r="4.6" />
          <circle cx="18.1" cy="13.7" r="4.6" />
          <path d="M9.6 11.6 L14.4 11.6 L14.4 15.2 L12.9 15.2 L14.1 22.8 L9.9 22.8 L11.1 15.2 L9.6 15.2 Z" />
        </svg>
      );
    case 'H':
      // Full, classic rounded double-arch heart
      return (
        <svg
          width={size}
          height={size}
          viewBox="0 0 24 24"
          fill="currentColor"
          className={className}
          aria-hidden="true"
        >
          <path d="M12 22.2 C12 22.2 2.2 15.3 2.2 8.7 C2.2 5.0 5.0 2.3 8.2 2.3 C10.1 2.3 11.4 3.4 12 4.9 C12.6 3.4 13.9 2.3 15.8 2.3 C19.0 2.3 21.8 5.0 21.8 8.7 C21.8 15.3 12 22.2 12 22.2 Z" />
        </svg>
      );
    case 'D':
      // Crisp, elongated 4-point diamond
      return (
        <svg
          width={size}
          height={size}
          viewBox="0 0 24 24"
          fill="currentColor"
          className={className}
          aria-hidden="true"
        >
          <path d="M12 1.2 L20.8 12 L12 22.8 L3.2 12 Z" />
        </svg>
      );
  }
};

function formatRank(rank: number): string {
  if (rank === 14) return 'A';
  if (rank === 13) return 'K';
  if (rank === 12) return 'Q';
  if (rank === 11) return 'J';
  return String(rank);
}

export type CardVariant = 'hero' | 'board' | 'showdown' | 'opponent';

interface PlayingCardProps {
  card: Card;
  faceDown?: boolean;
  variant: CardVariant;
}

const PIP_SIZES: Record<CardVariant, { corner: number; main: number }> = {
  board: { corner: 12, main: 32 },
  hero: { corner: 11, main: 30 },
  showdown: { corner: 10, main: 23 },
  opponent: { corner: 9, main: 17 },
};

const SUIT_LABELS: Record<Suit, string> = {
  H: 'Hearts',
  D: 'Diamonds',
  C: 'Clubs',
  S: 'Spades',
};

/**
 * Jumbo-index playing card component: bold corner rank + mini suit, paired with an
 * oversized center SVG suit icon for rapid, low-strain reading.
 */
export const PlayingCard: React.FC<PlayingCardProps> = ({ card, faceDown = false, variant }) => {
  if (faceDown) {
    return <div className={`playing-card face-down card-variant-${variant}`} aria-label="Face-down card" />;
  }

  const isRed = card.suit === 'H' || card.suit === 'D';
  const rankStr = formatRank(card.rank);
  const isTen = card.rank === 10;
  const sizes = PIP_SIZES[variant];

  return (
    <div
      className={`playing-card card-variant-${variant} ${isRed ? 'suit-red' : 'suit-black'}`}
      aria-label={`${rankStr} of ${SUIT_LABELS[card.suit]}`}
    >
      <div className="card-corner-index">
        <span className={`card-rank ${isTen ? 'is-ten' : ''}`}>{rankStr}</span>
        <SuitIcon suit={card.suit} size={sizes.corner} className="card-corner-suit" />
      </div>
      <div className="card-main-pip">
        <SuitIcon suit={card.suit} size={sizes.main} />
      </div>
    </div>
  );
};

interface InlineCardPillProps {
  card: Card;
}

/**
 * Compact, high-contrast inline card badge for Hand History & Session Review panels.
 */
export const InlineCardPill: React.FC<InlineCardPillProps> = ({ card }) => {
  const isRed = card.suit === 'H' || card.suit === 'D';
  return (
    <span className={`inline-card-pill ${isRed ? 'suit-red' : 'suit-black'}`}>
      <span>{formatRank(card.rank)}</span>
      <SuitIcon suit={card.suit} size={11} />
    </span>
  );
};
