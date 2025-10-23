import React, { useState, useEffect } from 'react';
import { User, Plus, X, Check } from 'lucide-react';

interface CustomerProfile {
  id: string;
  name: string;
  email: string;
  color: string;
}

const DEFAULT_PROFILES: CustomerProfile[] = [
  { id: 'customer_1', name: 'John Smith', email: 'john.smith@email.com', color: 'bg-blue-500' },
  { id: 'customer_2', name: 'Sarah Johnson', email: 'sarah.j@email.com', color: 'bg-purple-500' },
  { id: 'customer_3', name: 'Mike Chen', email: 'mike.chen@email.com', color: 'bg-green-500' },
];

export const CustomerProfileSelector: React.FC = () => {
  const [profiles, setProfiles] = useState<CustomerProfile[]>(DEFAULT_PROFILES);
  const [currentProfile, setCurrentProfile] = useState<CustomerProfile | null>(null);
  const [showModal, setShowModal] = useState(false);
  const [showAddForm, setShowAddForm] = useState(false);
  const [newProfile, setNewProfile] = useState({ name: '', email: '' });

  useEffect(() => {
    // Load saved profiles from localStorage
    const saved = localStorage.getItem('customer_profiles');
    if (saved) {
      setProfiles(JSON.parse(saved));
    }
    
    // Load current profile
    const currentId = localStorage.getItem('shopzone_user_id');
    const current = profiles.find(p => p.id === currentId);
    if (current) {
      setCurrentProfile(current);
    }
  }, []);

  const switchProfile = (profile: CustomerProfile) => {
    setCurrentProfile(profile);
    localStorage.setItem('shopzone_user_id', profile.id);
    localStorage.setItem('current_customer_profile', JSON.stringify(profile));
    setShowModal(false);
    // Reload page to refresh cart for new user
    window.location.reload();
  };

  const addNewProfile = () => {
    if (!newProfile.name || !newProfile.email) return;
    
    const colors = ['bg-red-500', 'bg-orange-500', 'bg-yellow-500', 'bg-teal-500', 'bg-indigo-500', 'bg-pink-500'];
    const randomColor = colors[Math.floor(Math.random() * colors.length)];
    
    const profile: CustomerProfile = {
      id: `customer_${Date.now()}`,
      name: newProfile.name,
      email: newProfile.email,
      color: randomColor,
    };
    
    const updated = [...profiles, profile];
    setProfiles(updated);
    localStorage.setItem('customer_profiles', JSON.stringify(updated));
    
    switchProfile(profile);
    setShowAddForm(false);
    setNewProfile({ name: '', email: '' });
  };

  const deleteProfile = (profileId: string) => {
    const updated = profiles.filter(p => p.id !== profileId);
    setProfiles(updated);
    localStorage.setItem('customer_profiles', JSON.stringify(updated));
    
    if (currentProfile?.id === profileId) {
      setCurrentProfile(null);
      localStorage.removeItem('shopzone_user_id');
      localStorage.removeItem('current_customer_profile');
    }
  };

  return (
    <>
      {/* Profile Button */}
      <button
        onClick={() => setShowModal(true)}
        className="flex items-center gap-2 px-3 py-2 bg-gray-100 hover:bg-gray-200 rounded-lg transition"
      >
        <div className={`w-8 h-8 rounded-full ${currentProfile?.color || 'bg-gray-400'} flex items-center justify-center text-white text-sm font-bold`}>
          {currentProfile ? currentProfile.name.charAt(0) : <User size={16} />}
        </div>
        <div className="text-left hidden md:block">
          <div className="text-sm font-medium">{currentProfile?.name || 'Select Customer'}</div>
          <div className="text-xs text-gray-500">{currentProfile?.email || 'Demo Mode'}</div>
        </div>
      </button>

      {/* Modal */}
      {showModal && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
          <div className="bg-white rounded-lg p-6 w-full max-w-md">
            <div className="flex justify-between items-center mb-4">
              <h2 className="text-xl font-bold">Select Customer Profile</h2>
              <button onClick={() => setShowModal(false)} className="hover:bg-gray-100 p-2 rounded">
                <X size={20} />
              </button>
            </div>

            <div className="space-y-2 mb-4">
              {profiles.map(profile => (
                <div
                  key={profile.id}
                  className={`flex items-center justify-between p-3 rounded-lg border-2 cursor-pointer hover:bg-gray-50 ${
                    currentProfile?.id === profile.id ? 'border-blue-500 bg-blue-50' : 'border-gray-200'
                  }`}
                  onClick={() => switchProfile(profile)}
                >
                  <div className="flex items-center gap-3">
                    <div className={`w-10 h-10 rounded-full ${profile.color} flex items-center justify-center text-white font-bold`}>
                      {profile.name.charAt(0)}
                    </div>
                    <div>
                      <div className="font-medium">{profile.name}</div>
                      <div className="text-sm text-gray-500">{profile.email}</div>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    {currentProfile?.id === profile.id && (
                      <Check size={20} className="text-blue-500" />
                    )}
                    {profiles.length > 1 && (
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          deleteProfile(profile.id);
                        }}
                        className="hover:bg-red-100 text-red-500 p-1 rounded"
                      >
                        <X size={16} />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>

            {!showAddForm ? (
              <button
                onClick={() => setShowAddForm(true)}
                className="w-full bg-blue-500 hover:bg-blue-600 text-white py-2 rounded-lg flex items-center justify-center gap-2"
              >
                <Plus size={20} />
                Add New Customer
              </button>
            ) : (
              <div className="border-2 border-dashed border-gray-300 rounded-lg p-4">
                <h3 className="font-medium mb-3">New Customer Profile</h3>
                <input
                  type="text"
                  placeholder="Customer Name"
                  value={newProfile.name}
                  onChange={(e) => setNewProfile({...newProfile, name: e.target.value})}
                  className="w-full border rounded px-3 py-2 mb-2"
                />
                <input
                  type="email"
                  placeholder="Email"
                  value={newProfile.email}
                  onChange={(e) => setNewProfile({...newProfile, email: e.target.value})}
                  className="w-full border rounded px-3 py-2 mb-3"
                />
                <div className="flex gap-2">
                  <button
                    onClick={addNewProfile}
                    className="flex-1 bg-green-500 hover:bg-green-600 text-white py-2 rounded"
                  >
                    Create
                  </button>
                  <button
                    onClick={() => {
                      setShowAddForm(false);
                      setNewProfile({ name: '', email: '' });
                    }}
                    className="flex-1 bg-gray-300 hover:bg-gray-400 py-2 rounded"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
};

