import { useSearchParams } from 'react-router-dom';
import React from 'react';
import ChatConversationView from '../../components/chat/ChatConversationView';
import ParticipantInfoModal from './ParticipantInfoModal';

const CompanyConversation = () => {
  const [params] = useSearchParams();
  return (
  <ChatConversationView
    audience="company"
    backPath={params.has('inbox') ? `/company/messages?${params}` : '/company/messages'}
    ParticipantInfoModal={ParticipantInfoModal}
  />
  );
};

export default CompanyConversation;
