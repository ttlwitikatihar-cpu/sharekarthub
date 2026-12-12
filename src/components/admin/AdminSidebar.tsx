import { LayoutDashboard, Users, Package, ShoppingCart, Flag, LifeBuoy, ScrollText, Settings, DatabaseBackup, BarChart3, ShieldAlert, Power, Tags, Bot } from "lucide-react";
import {
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@/components/ui/sidebar";

const items = [
  { title: "Dashboard", value: "dashboard", icon: LayoutDashboard },
  { title: "Analytics", value: "analytics", icon: BarChart3 },
  { title: "Users", value: "users", icon: Users },
  { title: "Listings", value: "listings", icon: Package },
  { title: "Category Review", value: "catalog", icon: Tags },
  { title: "AI Assistant", value: "assistant", icon: Bot },
  { title: "Orders", value: "orders", icon: ShoppingCart },
  { title: "Fraud Detection", value: "fraud", icon: ShieldAlert },
  { title: "Reports", value: "reports", icon: Flag },
  { title: "Tickets", value: "tickets", icon: LifeBuoy },
  { title: "Activity Logs", value: "logs", icon: ScrollText },
  { title: "Backup & Restore", value: "backup", icon: DatabaseBackup },
  { title: "Maintenance", value: "maintenance", icon: Power },
  { title: "Settings", value: "settings", icon: Settings },

];

interface AdminSidebarProps {
  activeTab: string;
  onTabChange: (tab: string) => void;
}

const AdminSidebar = ({ activeTab, onTabChange }: AdminSidebarProps) => {
  return (
    <Sidebar collapsible="icon">
      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupLabel>Admin Panel</SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu>
              {items.map((item) => (
                <SidebarMenuItem key={item.value}>
                  <SidebarMenuButton
                    isActive={activeTab === item.value}
                    onClick={() => onTabChange(item.value)}
                    tooltip={item.title}
                  >
                    <item.icon className="h-4 w-4" />
                    <span>{item.title}</span>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              ))}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>
    </Sidebar>
  );
};

export default AdminSidebar;
