import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { httpsCallable } from 'firebase/functions';
import Companies from './Companies';
import CompanyPublicProfile from './CompanyPublicProfile';
jest.mock('../../utils/config',()=>({functions:{}}));
jest.mock('../../layout/PublicHeader',()=>()=>null);
jest.mock('../../layout/Footer',()=>()=>null);
jest.mock('firebase/functions',()=>({httpsCallable:jest.fn()}));
test('directory shows useful recovery and retry loads profiles after a callable failure',async()=>{
  const call=jest.fn().mockRejectedValueOnce(new Error('internal')).mockResolvedValueOnce({data:{status:200,companies:[{id:'opaque-company-id',name:'Pool Care',services:[],serviceAreas:[],serviceZipCodes:[],profileUrl:'/companies/profile/opaque-company-id'}]}});
  httpsCallable.mockReturnValue(call);
  const log=jest.spyOn(console,'error').mockImplementation(()=>{});
  try{
    render(<MemoryRouter future={{v7_startTransition:true,v7_relativeSplatPath:true}}><Companies/></MemoryRouter>);
    expect(await screen.findByRole('alert')).toHaveTextContent('temporarily unavailable');
    expect(screen.queryByText('internal',{exact:true})).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button',{name:'Try again'}));
    expect(await screen.findByText('Pool Care')).toBeInTheDocument();
    expect(call).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByText('opaque-company-id')).not.toBeInTheDocument();
  }finally{log.mockRestore();}
});

test('service phrases are searchable in the directory and appear as separate profile tags', async () => {
  const company = {
    id: 'pool-care',
    name: 'Pool Care',
    services: ['equipment_repair', 'led_light_upgrade', 'Spa pH check', 'custom_water_testing', 'Equipment Repair'],
  };
  httpsCallable.mockImplementation((_functions, name) => async () => ({
    data: name === 'listPublicCompanies' ? { status: 200, companies: [company] } : { status: 200, company },
  }));

  render(
    <MemoryRouter initialEntries={['/companies']} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <Routes>
        <Route path="/companies" element={<Companies />} />
        <Route path="/companies/profile/:companyId" element={<CompanyPublicProfile />} />
      </Routes>
    </MemoryRouter>
  );

  expect(await screen.findByText('Equipment Repair')).toBeInTheDocument();
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'equipment repair' } });
  fireEvent.click(screen.getByRole('link', { name: 'Public profile' }));

  expect(await screen.findByRole('heading', { name: 'Services' })).toBeInTheDocument();
  expect(screen.getByText('Equipment Repair')).toBeInTheDocument();
  expect(screen.getByText('LED Light Upgrade')).toBeInTheDocument();
  expect(screen.getByText('Spa pH check')).toBeInTheDocument();
  expect(screen.getByText('Custom Water Testing')).toBeInTheDocument();
  expect(screen.queryByText('equipment_repair')).not.toBeInTheDocument();
});

test('the public profile keeps company branding, service and contact actions available', async () => {
  const company = {
    id: 'pool-care',
    name: 'Pool Care',
    verified: true,
    logoUrl: '/pool-care-logo.png',
    publicHeaderImageUrl: '/pool-care-cover.jpg',
    bio: 'Local pool and spa care.',
    phoneNumber: '+16195550100',
    email: 'care@example.com',
    website: 'example.com',
    serviceAreas: ['La Mesa'],
    serviceZipCodes: ['91942', '91941'],
  };
  httpsCallable.mockReturnValue(async () => ({ data: { status: 200, company } }));

  render(
    <MemoryRouter initialEntries={['/companies/profile/pool-care']} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <Routes>
        <Route path="/companies/profile/:companyId" element={<CompanyPublicProfile />} />
      </Routes>
    </MemoryRouter>
  );

  expect(await screen.findByRole('heading', { name: company.name, level: 1 })).toBeVisible();
  expect(screen.getByText('Verified company')).toBeVisible();
  expect(screen.getByRole('region', { name: 'About' })).toHaveTextContent(company.bio);
  const serviceArea = screen.getByRole('region', { name: 'Service Area' });
  expect(serviceArea).toHaveTextContent('La Mesa');
  expect(serviceArea).toHaveTextContent('91942, 91941');
  expect(screen.getByRole('link', { name: 'Request service' })).toHaveAttribute('href', '/request-service/pool-care');
  expect(screen.getByRole('link', { name: 'Visit website' })).toHaveAttribute('href', 'https://example.com');
  expect(screen.getByRole('link', { name: /phone/i })).toHaveAttribute('href', 'tel:+16195550100');
  expect(screen.getByRole('link', { name: /email/i })).toHaveAttribute('href', 'mailto:care@example.com');
});
