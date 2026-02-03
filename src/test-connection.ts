import { JenkinsClient } from './jenkins-client.js';

async function testJenkinsConnection() {
  console.log('Testing Jenkins connection...');
  
  const client = new JenkinsClient();
  
  try {
    // Test listing jobs
    console.log('\n1. Testing listJobs...');
    const jobs = await client.listJobs();
    console.log('Jobs found:', jobs.length);
    if (jobs.length > 0) {
      console.log('First job:', jobs[0]);
    }
    
    console.log('\n✅ All tests passed!');
    
  } catch (error) {
    console.error('\n❌ Test failed:', error instanceof Error ? error.message : error);
    
    if (error instanceof Error && error.message.includes('401')) {
      console.log('\n💡 Tip: Please check your Jenkins credentials in the .env file');
    } else if (error instanceof Error && error.message.includes('ECONNREFUSED')) {
      console.log('\n💡 Tip: Please make sure Jenkins is running and accessible');
    }
  }
}

testJenkinsConnection();
