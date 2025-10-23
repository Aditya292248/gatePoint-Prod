import React, { useState, useEffect } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { heroBanners } from '../data/heroBanners';

export const HeroBanner: React.FC = () => {
  const [currentSlide, setCurrentSlide] = useState(0);

  useEffect(() => {
    const timer = setInterval(() => {
      setCurrentSlide(prev => (prev + 1) % heroBanners.length);
    }, 4000);
    return () => clearInterval(timer);
  }, []);

  const goToPrevious = () => {
    setCurrentSlide(prev => (prev - 1 + heroBanners.length) % heroBanners.length);
  };

  const goToNext = () => {
    setCurrentSlide(prev => (prev + 1) % heroBanners.length);
  };

  return (
    <div className="relative h-96 overflow-hidden">
      {heroBanners.map((banner, index) => (
        <div
          key={index}
          className={`absolute inset-0 transition-opacity duration-1000 ${
            index === currentSlide ? 'opacity-100' : 'opacity-0'
          }`}
          style={{ background: banner.bg }}
        >
          <div className="max-w-screen-2xl mx-auto px-4 h-full flex items-center">
            <div className="text-white">
              <h2 className="text-5xl font-bold mb-4">{banner.text}</h2>
              <p className="text-2xl mb-6">{banner.subtext}</p>
              <button className="bg-white text-gray-900 px-8 py-3 rounded-md font-semibold hover:bg-gray-100">
                Shop Now
              </button>
            </div>
          </div>
        </div>
      ))}
      <button
        onClick={goToPrevious}
        className="absolute left-4 top-1/2 -translate-y-1/2 bg-white bg-opacity-80 p-2 rounded-full hover:bg-opacity-100 transition"
      >
        <ChevronLeft size={24} />
      </button>
      <button
        onClick={goToNext}
        className="absolute right-4 top-1/2 -translate-y-1/2 bg-white bg-opacity-80 p-2 rounded-full hover:bg-opacity-100 transition"
      >
        <ChevronRight size={24} />
      </button>
    </div>
  );
};

