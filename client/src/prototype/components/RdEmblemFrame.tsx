import { useState } from 'react';
import { Clock, Gamepad2 } from 'lucide-react';

export interface RdEmblemFrameProps {
  size?: 'sm' | 'lg';
  src?: string;
  alt?: string;
}

export function RdEmblemFrame({
  size = 'lg',
  src = '/assets/prototype/rd-welcome-emblem.png',
  alt = '3D orange gaming controller and frosted glass timer clock',
}: RdEmblemFrameProps) {
  const [imageFailed, setImageFailed] = useState(false);

  return (
    <div className={`rd-emblem-frame rd-emblem-frame-${size}`}>
      {!imageFailed ? (
        <img
          src={src}
          alt={alt}
          referrerPolicy="no-referrer"
          className="rd-emblem-img"
          onError={() => setImageFailed(true)}
        />
      ) : (
        <div className="rd-emblem-fallback" aria-label={alt}>
          <div className="rd-emblem-fallback-icons">
            <Gamepad2 size={size === 'lg' ? 42 : 22} />
            <Clock size={size === 'lg' ? 38 : 20} />
          </div>
          {size === 'lg' && <span>RD Time</span>}
        </div>
      )}
    </div>
  );
}
