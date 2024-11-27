"use client";

import { useState } from "react";
import { Shield, Bell, Network, Cog } from "lucide-react";
import { Services } from "./settings/Services";
import { Security } from "./settings/Security";
import { General } from "./settings/General";

export function Settings() {
  const [selectedMethod, setSelectedMethod] = useState("general");

  const tabs = [
    {
      id: "general",
      label: "General",
      icon: Cog,
      content: <General />,
    },
    {
      id: "security",
      label: "Security",
      icon: Shield,
      content: <Security />,
    },
    {
      id: "services",
      label: "Services",
      icon: Network,
      content: <Services />,
    },
    {
      id: "notifications",
      label: "Notifications",
      icon: Bell,
      content: "Notification preferences",
    },
  ];

  return (
    <div className="p-6 min-h-screen bg-white dark:bg-gray-900">
      <h1 className="text-2xl font-semibold text-gray-800 dark:text-gray-200 mb-6">
        Settings
      </h1>
      <div className="w-full">
        <div className="border-b border-gray-200 dark:border-gray-700">
          <div className="flex">
            {tabs.map((tab) => (
              <button
                key={tab.id}
                onClick={() => setSelectedMethod(tab.id)}
                className={`
                  flex items-center justify-center py-2 text-md font-medium
                  transition-colors relative flex-1
                  ${
                    selectedMethod === tab.id
                      ? "text-purple-600 dark:text-blue-400"
                      : "text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-800/50"
                  }
                `}
              >
                <tab.icon className="w-4 h-4 mr-2" />
                <span>{tab.label}</span>
                {selectedMethod === tab.id && (
                  <span className="absolute bottom-[-1px] bottom-0 left-0 right-0 w-full h-0.5 bg-purple-600 dark:bg-blue-600"></span>
                )}
              </button>
            ))}
          </div>
        </div>
        <div className="mt-6 p-4">
          {tabs.map((tab) => (
            <div
              key={tab.id}
              className={`${
                selectedMethod === tab.id ? "block" : "hidden"
              } text-gray-600 dark:text-gray-300`}
            >
              {tab.content}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
