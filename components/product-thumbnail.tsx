import Image from 'next/image';

type Props = {
  src?: string | null;
  name: string;
  category?: string | null;
  width: number;
  height: number;
  sizes: string;
  className?: string;
};

// Uploaded photos always take precedence. Only illustrate bagged coffee;
// packs, tea, supplies and unknown formats keep the general brand mark.
export function ProductThumbnail({ src, name, category, ...image }: Props) {
  const coffeeBag = category
    ? ['whole_bean', 'ground'].includes(category)
    : /\b(whole bean|ground|[\d.]+\s*lb)\b/i.test(name) && !/\b(packs?|tea|boxes|box|pods?)\b/i.test(name);
  if (src || !coffeeBag) {
    return <Image {...image} src={src || '/sobrew-product-default.png'} alt="" />;
  }

  const tone = /dark roast|curious phenomenon/i.test(name) ? 'charcoal'
    : /light roast|mental twist/i.test(name) ? 'clay'
    : /decaf|fourth dimension/i.test(name) ? 'oat' : 'forest';
  return <span className={`coffee-thumb ${image.className ?? ''}`} data-tone={tone} aria-hidden="true">
    <span className="coffee-pouch">
      <span className="coffee-label">Sobrew</span>
    </span>
  </span>;
}
