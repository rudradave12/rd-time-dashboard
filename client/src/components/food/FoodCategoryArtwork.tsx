import React, { useEffect, useState } from 'react';
import type {
  FoodImageFitMode,
  FoodImageFocalPosition,
  PosFoodItemType,
} from '@rd-dashboard/shared';
import {
  resolveFoodArtworkCategory,
  resolveFoodObjectPositionCss,
  sanitizePersistentFoodImageUrl,
  type FoodArtworkCategory,
} from '../../utils/foodCatalogModel.ts';

interface FoodArtworkSvgProps {
  readonly kind: FoodArtworkCategory;
  readonly className?: string;
}

/**
 * Custom RD-branded vegetarian food category SVG illustrations
 * in RD Orange (#F16B36, #FFAA65, #FFD5B6), Warm Cream (#FFF6EE), and Charcoal (#24232B).
 */
export const FoodCategorySvgArtwork: React.FC<FoodArtworkSvgProps> = ({ kind, className }) => {
  switch (kind) {
    case 'beverage':
      return (
        <svg viewBox="0 0 96 96" fill="none" className={className} aria-hidden="true">
          <rect width="96" height="96" rx="20" fill="#FFF1E4" />
          <circle cx="72" cy="24" r="14" fill="#FFD5B6" fillOpacity="0.65" />
          <path d="M55 15L50 32" stroke="#24232B" strokeWidth="3.5" strokeLinecap="round" />
          <path d="M55 15L63 13" stroke="#F16B36" strokeWidth="3.5" strokeLinecap="round" />
          <path
            d="M31 34H65L60.5 76C60.1 79.4 57.2 82 53.8 82H42.2C38.8 82 35.9 79.4 35.5 76L31 34Z"
            fill="#FFFFFF"
            stroke="#24232B"
            strokeWidth="2.8"
            strokeLinejoin="round"
          />
          <path d="M33.5 47H62.5L59.3 75C59 77.6 56.8 79.5 54.2 79.5H41.8C39.2 79.5 37 77.6 36.7 75L33.5 47Z" fill="#F16B36" />
          <path d="M34.5 52C40 48 46 56 52 52C56 49.5 59.5 50.5 62 52" stroke="#FFD5B6" strokeWidth="3" strokeLinecap="round" />
          <rect x="27" y="29" width="42" height="7" rx="3.5" fill="#24232B" />
          <rect x="42" y="59" width="9" height="9" rx="2.5" transform="rotate(-12 42 59)" fill="#FFF6EE" fillOpacity="0.72" />
          <rect x="50" y="64" width="7" height="7" rx="2" transform="rotate(14 50 64)" fill="#FFD5B6" fillOpacity="0.85" />
        </svg>
      );

    case 'sandwich':
      return (
        <svg viewBox="0 0 96 96" fill="none" className={className} aria-hidden="true">
          <rect width="96" height="96" rx="20" fill="#FFF1E4" />
          <circle cx="24" cy="72" r="14" fill="#FFD5B6" fillOpacity="0.7" />
          <path
            d="M22 60L50 24C52.5 21 57 21 59.5 24L75 56C76.8 59.5 74.2 63.5 70.3 63.5H25.7C21.8 63.5 19.6 59 22 56V60Z"
            fill="#FFAA65"
            stroke="#24232B"
            strokeWidth="2.8"
            strokeLinejoin="round"
          />
          <path
            d="M20 64H74C75.7 64 77 65.3 77 67V71C77 73.2 75.2 75 73 75H23C20.8 75 19 73.2 19 71V67C19 65.3 20.3 64 22 64H20Z"
            fill="#FFFFFF"
            stroke="#24232B"
            strokeWidth="2.8"
          />
          <path d="M24 64C29 60 34 66 39 62C44 58 49 65 55 61C60 58 66 64 72 62" stroke="#15803D" strokeWidth="3.5" strokeLinecap="round" />
          <path d="M27 69H69" stroke="#F16B36" strokeWidth="3.5" strokeLinecap="round" />
          <line x1="45" y1="36" x2="54" y2="45" stroke="#A93800" strokeWidth="2.8" strokeLinecap="round" />
          <line x1="51" y1="30" x2="60" y2="39" stroke="#A93800" strokeWidth="2.8" strokeLinecap="round" />
        </svg>
      );

    case 'noodles':
      return (
        <svg viewBox="0 0 96 96" fill="none" className={className} aria-hidden="true">
          <rect width="96" height="96" rx="20" fill="#FFF1E4" />
          <path d="M36 22C34 26 38 28 36 32" stroke="#F16B36" strokeWidth="2.6" strokeLinecap="round" />
          <path d="M48 18C46 22 50 25 48 29" stroke="#F16B36" strokeWidth="2.6" strokeLinecap="round" />
          <path d="M60 22C58 26 62 28 60 32" stroke="#F16B36" strokeWidth="2.6" strokeLinecap="round" />
          <path d="M58 28L79 20" stroke="#24232B" strokeWidth="3" strokeLinecap="round" />
          <path d="M60 35L81 29" stroke="#A93800" strokeWidth="3" strokeLinecap="round" />
          <path d="M25 47C29 38 38 35 48 35C58 35 67 38 71 47" fill="#FFAA65" stroke="#24232B" strokeWidth="2.6" />
          <path d="M32 45C36 41 42 42 48 44C54 46 60 41 64 45" stroke="#A93800" strokeWidth="2.4" strokeLinecap="round" />
          <path d="M20 47H76C75 65 64 76 48 76C32 76 21 65 20 47Z" fill="#24232B" />
          <path d="M26 53H70" stroke="#F16B36" strokeWidth="3.5" strokeLinecap="round" />
          <rect x="37" y="75" width="22" height="5" rx="2.5" fill="#F16B36" />
        </svg>
      );

    case 'fries':
      return (
        <svg viewBox="0 0 96 96" fill="none" className={className} aria-hidden="true">
          <rect width="96" height="96" rx="20" fill="#FFF1E4" />
          <rect x="29" y="21" width="7" height="32" rx="3" transform="rotate(-8 29 21)" fill="#FFAA65" stroke="#24232B" strokeWidth="2.2" />
          <rect x="39" y="16" width="7" height="36" rx="3" fill="#FFD5B6" stroke="#24232B" strokeWidth="2.2" />
          <rect x="49" y="18" width="7" height="34" rx="3" transform="rotate(4 49 18)" fill="#FFAA65" stroke="#24232B" strokeWidth="2.2" />
          <rect x="59" y="22" width="7" height="31" rx="3" transform="rotate(10 59 22)" fill="#FFD5B6" stroke="#24232B" strokeWidth="2.2" />
          <path
            d="M24 44H36C38 51 43 54 48 54C53 54 58 51 60 44H72L66 78C65.5 80.5 63.3 82 60.8 82H35.2C32.7 82 30.5 80.5 30 78L24 44Z"
            fill="#F16B36"
            stroke="#24232B"
            strokeWidth="2.8"
            strokeLinejoin="round"
          />
          <circle cx="48" cy="67" r="6" fill="#FFF6EE" />
          <circle cx="48" cy="67" r="2.6" fill="#24232B" />
        </svg>
      );

    case 'combo':
      return (
        <svg viewBox="0 0 96 96" fill="none" className={className} aria-hidden="true">
          <rect width="96" height="96" rx="20" fill="#FFF1E4" />
          <path d="M22 47C22 33 33.5 24 48 24C62.5 24 74 33 74 47H22Z" fill="#FFAA65" stroke="#24232B" strokeWidth="2.8" strokeLinejoin="round" />
          <circle cx="38" cy="34" r="2" fill="#FFF6EE" />
          <circle cx="49" cy="31" r="2" fill="#FFF6EE" />
          <circle cx="59" cy="36" r="2" fill="#FFF6EE" />
          <path d="M21 51C27 47 32 54 38 50C44 46 50 54 56 50C62 46 68 53 75 50" stroke="#15803D" strokeWidth="4" strokeLinecap="round" />
          <rect x="21" y="55" width="54" height="10" rx="5" fill="#A93800" stroke="#24232B" strokeWidth="2.6" />
          <path d="M24 65H72V70C72 74.4 68.4 78 64 78H32C27.6 78 24 74.4 24 70V65Z" fill="#FFD5B6" stroke="#24232B" strokeWidth="2.8" />
        </svg>
      );

    case 'addon':
      return (
        <svg viewBox="0 0 96 96" fill="none" className={className} aria-hidden="true">
          <rect width="96" height="96" rx="20" fill="#FFF1E4" />
          <circle cx="48" cy="44" r="21" fill="#FFD5B6" />
          <path d="M24 48H72L67 71C66.2 74.5 63.1 77 59.5 77H36.5C32.9 77 29.8 74.5 29 71L24 48Z" fill="#24232B" />
          <ellipse cx="48" cy="48" rx="24" ry="8" fill="#F16B36" stroke="#24232B" strokeWidth="2.6" />
          <path d="M39 46C43 43 52 44 56 47" stroke="#FFF6EE" strokeWidth="2.8" strokeLinecap="round" />
          <circle cx="69" cy="27" r="9" fill="#F16B36" />
          <path d="M69 23V31M65 27H73" stroke="#FFFFFF" strokeWidth="2.6" strokeLinecap="round" />
        </svg>
      );

    default:
      return (
        <svg viewBox="0 0 96 96" fill="none" className={className} aria-hidden="true">
          <rect width="96" height="96" rx="20" fill="#FFF1E4" />
          <circle cx="48" cy="50" r="27" fill="#FFFFFF" stroke="#24232B" strokeWidth="2.8" />
          <circle cx="48" cy="50" r="19" fill="#FFD5B6" />
          <circle cx="42" cy="46" r="6" fill="#F16B36" />
          <circle cx="55" cy="47" r="5" fill="#A93800" />
          <circle cx="48" cy="57" r="5.5" fill="#FFAA65" />
          <path d="M35 28H61" stroke="#F16B36" strokeWidth="3" strokeLinecap="round" />
        </svg>
      );
  }
};

export interface FoodProductThumbnailProps {
  readonly imageUrl?: string | null;
  readonly imagePosition?: FoodImageFocalPosition;
  readonly imageFit?: FoodImageFitMode;
  readonly categoryName?: string | null;
  readonly itemName?: string | null;
  readonly itemType?: PosFoodItemType;
  readonly alt?: string;
  readonly size?: 'sm' | 'md' | 'lg';
  readonly className?: string;
}

/**
 * Shared product thumbnail that renders an uploaded food photo with focal position/fit
 * and gracefully falls back to a bespoke RD category SVG illustration with zero broken icons.
 */
export const FoodProductThumbnail: React.FC<FoodProductThumbnailProps> = ({
  imageUrl,
  imagePosition = 'center',
  imageFit = 'cover',
  categoryName,
  itemName,
  itemType = 'FOOD',
  alt,
  size = 'md',
  className = '',
}) => {
  const safeSrc = sanitizePersistentFoodImageUrl(imageUrl);
  const [imgFailed, setImgFailed] = useState<boolean>(false);

  useEffect(() => {
    setImgFailed(false);
  }, [safeSrc]);

  const artworkKind = resolveFoodArtworkCategory(categoryName, itemName, itemType);
  const showImage = Boolean(safeSrc && !imgFailed);

  return (
    <div
      className={`rd-food-thumb is-${size} ${showImage ? 'has-photo' : 'has-artwork'} ${className}`.trim()}
      data-has-custom-image={showImage ? 'true' : 'false'}
    >
      {showImage ? (
        <img
          src={safeSrc!}
          alt={alt || itemName || 'Food item'}
          className="rd-food-thumb-img"
          style={{
            objectFit: imageFit === 'contain' ? 'contain' : 'cover',
            objectPosition: resolveFoodObjectPositionCss(imagePosition),
          }}
          loading="lazy"
          onError={() => setImgFailed(true)}
        />
      ) : (
        <FoodCategorySvgArtwork kind={artworkKind} className="rd-food-thumb-svg" />
      )}
    </div>
  );
};

export interface FoodCategoryTabIconProps {
  readonly categoryName?: string | null;
  readonly isAll?: boolean;
  readonly size?: number;
  readonly className?: string;
}

/**
 * Compact vector icon for horizontal food category selector tabs (zero emojis).
 * Inherits currentColor so it adapts seamlessly to dark charcoal tabs and active RD Orange tabs.
 */
export const FoodCategoryTabIcon: React.FC<FoodCategoryTabIconProps> = ({
  categoryName,
  isAll = false,
  size = 18,
  className = '',
}) => {
  if (isAll) {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
        <rect x="3.5" y="3.5" width="7" height="7" rx="2" stroke="currentColor" strokeWidth="2" />
        <rect x="13.5" y="3.5" width="7" height="7" rx="2" stroke="currentColor" strokeWidth="2" />
        <rect x="3.5" y="13.5" width="7" height="7" rx="2" stroke="currentColor" strokeWidth="2" />
        <rect x="13.5" y="13.5" width="7" height="7" rx="2" stroke="currentColor" strokeWidth="2" />
      </svg>
    );
  }

  const kind = resolveFoodArtworkCategory(categoryName, categoryName, 'FOOD');

  switch (kind) {
    case 'beverage':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <path d="M14.5 3L13 8" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
          <path d="M14.5 3L17.5 2.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
          <path d="M6.5 8H17.5L16.1 19.2C15.95 20.25 15.05 21 14 21H10C8.95 21 8.05 20.25 7.9 19.2L6.5 8Z" stroke="currentColor" strokeWidth="1.9" strokeLinejoin="round" />
          <path d="M5.5 8H18.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
          <path d="M8 13.5C9.5 12.4 11 14.3 12.5 13.5C14 12.7 15 13.2 16 13.5" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
        </svg>
      );

    case 'sandwich':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <path d="M4.5 14.5L12 5.5L19.5 14.5H4.5Z" stroke="currentColor" strokeWidth="1.9" strokeLinejoin="round" />
          <rect x="4" y="14.5" width="16" height="4.5" rx="2" stroke="currentColor" strokeWidth="1.9" />
          <path d="M10.5 9.5L13.5 12" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
        </svg>
      );

    case 'noodles':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <path d="M13 6.5L20 4" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
          <path d="M14 9.2L20.5 7.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
          <path d="M4 11.5H20C19.5 16.2 16.3 19.5 12 19.5C7.7 19.5 4.5 16.2 4 11.5Z" stroke="currentColor" strokeWidth="1.9" strokeLinejoin="round" />
          <path d="M9 20.5H15" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
          <path d="M7.5 11.5C8.3 9.2 10 8.5 12 8.5" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
        </svg>
      );

    case 'fries':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <path d="M8 9.5V5.5M12 9.5V4M16 9.5V6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
          <path d="M5.5 10H9C9.6 11.8 10.7 12.6 12 12.6C13.3 12.6 14.4 11.8 15 10H18.5L17 19.5C16.85 20.35 16.15 21 15.3 21H8.7C7.85 21 7.15 20.35 7 19.5L5.5 10Z" stroke="currentColor" strokeWidth="1.9" strokeLinejoin="round" />
        </svg>
      );

    case 'combo':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <path d="M4.5 11.5C4.5 7.8 7.8 5.5 12 5.5C16.2 5.5 19.5 7.8 19.5 11.5H4.5Z" stroke="currentColor" strokeWidth="1.9" strokeLinejoin="round" />
          <path d="M4 14.5H20" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" />
          <path d="M5.5 17H18.5V17.8C18.5 19.02 17.52 20 16.3 20H7.7C6.48 20 5.5 19.02 5.5 17.8V17Z" stroke="currentColor" strokeWidth="1.9" />
        </svg>
      );

    case 'addon':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <circle cx="12" cy="12" r="8" stroke="currentColor" strokeWidth="1.9" />
          <path d="M12 8.5V15.5M8.5 12H15.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
        </svg>
      );

    default:
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <circle cx="12" cy="13" r="7" stroke="currentColor" strokeWidth="1.9" />
          <circle cx="12" cy="13" r="3.2" stroke="currentColor" strokeWidth="1.6" />
          <path d="M8.5 4.5H15.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
        </svg>
      );
  }
};

